import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

const repository = "akshay08108/motopart-web";
const apkName = "PartX-Customer.apk";
const signingFingerprint = "09d716b6a6338a9fd369e5ced7e6dcc96f5a217706f858fdd72232d95c4804f1";
const apkPath = "android/app/build/outputs/apk/release/app-release.apk";
const manifestUrl = "https://partx.autos/android-releases.json";
const capacitorSettings = "android/capacitor.settings.gradle";
const { customer } = JSON.parse(readFileSync("public/android-releases.json", "utf8"));
const { versionCode, versionName } = customer;
const tag = `android-customer-${versionCode}`;

function run(program, args) {
  execFileSync(program, args, { stdio: "inherit" });
}

function read(program, args) {
  return execFileSync(program, args, { encoding: "utf8" }).trim();
}

function verifyApk(file) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk) throw new Error("Set ANDROID_HOME to the local Android SDK.");
  const tools = join(sdk, "build-tools", "36.0.0");
  const badging = read(join(tools, "aapt"), ["dump", "badging", file]);
  const metadata = badging.match(/^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/m);
  if (metadata?.[1] !== "com.partx.app" || Number(metadata[2]) !== versionCode || metadata[3] !== versionName || /^application-debuggable/m.test(badging)) {
    throw new Error("The APK must be a customer release build and match the web release manifest.");
  }
  const signature = read(join(tools, "apksigner"), ["verify", "--print-certs", file]);
  if (!signature.includes(`Signer #1 certificate SHA-256 digest: ${signingFingerprint}`)) {
    throw new Error("The APK signing certificate does not match the installed PartX customer app.");
  }
}

async function checkProduction() {
  const response = await fetch(manifestUrl, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Release manifest returned HTTP ${response.status}.`);
  return (await response.json()).customer;
}

async function release() {
  if (!Number.isSafeInteger(versionCode) || versionCode < 1 || !/^[\w.-]{1,24}$/.test(versionName)) {
    throw new Error("Set a valid customer version in public/android-releases.json.");
  }
  if (read("git", ["status", "--porcelain"])) throw new Error("Commit changes before releasing so Android and the web use the same source.");
  const revision = read("git", ["rev-parse", "HEAD"]);
  run("git", ["fetch", "origin", "main"]);
  run("git", ["merge-base", "--is-ancestor", "FETCH_HEAD", revision]);
  const live = await checkProduction();
  if (live?.versionCode > versionCode || (live?.versionCode === versionCode && live.versionName !== versionName)) {
    throw new Error("Increase the customer version code above the published version.");
  }

  const tagRef = `refs/tags/${tag}`;
  const publishedRevision = read("git", ["ls-remote", "origin", tagRef]).split(/\s+/)[0];
  if (publishedRevision && publishedRevision !== revision) {
    throw new Error(`${tag} already points to a different commit. Increase the customer version code.`);
  }
  if (!publishedRevision) {
    const settings = readFileSync(capacitorSettings);
    try {
      run("pnpm", ["android:customer"]);
    } finally {
      // Capacitor resolves local package paths during sync. Keep those paths out of Git.
      writeFileSync(capacitorSettings, settings);
    }
    verifyApk(apkPath);
    if (read("git", ["status", "--porcelain"])) throw new Error("The Android build changed tracked files. Review them before publishing.");
    run("git", ["push", "origin", `${revision}:refs/heads/releases/${tag}`]);
  }

  const staging = mkdtempSync(join(tmpdir(), "partx-customer-release-"));
  try {
    const file = join(staging, apkName);
    if (!publishedRevision) {
      copyFileSync(apkPath, file);
      run("gh", ["release", "create", tag, file, "--repo", repository, "--target", revision,
        "--title", `PartX Customer ${versionName}`, "--notes", `Built from ${revision}.`, "--latest=false"]);
    } else {
      run("gh", ["release", "download", tag, "--pattern", apkName, "--dir", staging, "--repo", repository]);
    }
    verifyApk(file);
    const download = `https://github.com/${repository}/releases/download/${tag}/${apkName}`;
    const asset = await fetch(download, { method: "HEAD", signal: AbortSignal.timeout(20_000) });
    if (!asset.ok) throw new Error(`Public APK download returned HTTP ${asset.status}. The website was not pushed.`);

    run("git", ["push", "origin", `${revision}:refs/heads/main`]);
    for (let attempt = 0; attempt < 36; attempt++) {
      const deployed = await checkProduction().catch(() => null);
      if (deployed?.versionCode === versionCode && deployed.versionName === versionName) {
        console.log(`PartX web release and customer APK ${versionName} are live.\n${download}`);
        return;
      }
      await setTimeout(5_000);
    }
    throw new Error("The APK is available. The production website has not announced it yet. Check the Vercel deployment and rerun to verify.");
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

release().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
