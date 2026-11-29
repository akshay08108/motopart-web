import type { Product, Vehicle, VerifiedProductFitment } from "./types";

type FitmentProduct = Pick<Product, "compatibleVehicleIds" | "verifiedFitments">;
type FitmentStatus = "verified" | "model" | "unknown" | "noVehicle";
export const fitmentLabels: Record<FitmentStatus, string> = {
  verified: "Verified for your vehicle",
  model: "Model match only",
  unknown: "Fitment unknown",
  noVehicle: "Select a vehicle to check fitment",
};

const clean = (value?: string) => typeof value === "string" ? value.trim().toLowerCase().replace(/\s+/g, " ") : "";

export function readVerifiedFitment(data: Record<string, unknown>): VerifiedProductFitment | undefined {
  const { vehicleModelId, year, fuel, variant, engine } = data;
  if (typeof vehicleModelId !== "string" || !vehicleModelId.trim() || typeof year !== "number" || !Number.isInteger(year)
    || typeof fuel !== "string" || !fuel.trim() || typeof variant !== "string" || !variant.trim()
    || (engine !== undefined && (typeof engine !== "string" || !engine.trim()))) return;
  return { vehicleModelId, year, fuel, variant, engine };
}

export function productFitment(product: FitmentProduct, vehicle?: Vehicle): FitmentStatus {
  if (!vehicle) return "noVehicle";
  const verified = product.verifiedFitments?.filter((row) => row.vehicleModelId === vehicle.vehicleModelId) ?? [];
  if (verified.some((row) => row.year === vehicle.year && clean(row.fuel) === clean(vehicle.fuel)
    && clean(row.variant) === clean(vehicle.variant) && (!row.engine || clean(row.engine) === clean(vehicle.engine)))) return "verified";
  if (product.compatibleVehicleIds.includes(vehicle.id)
    || (vehicle.vehicleModelId && product.compatibleVehicleIds.includes(vehicle.vehicleModelId))
    || verified.length > 0) return "model";
  return "unknown";
}

export function matchesVehicle(product: FitmentProduct, vehicle?: Vehicle): boolean {
  const status = productFitment(product, vehicle);
  return status === "model" || status === "verified";
}

export function sellerListsVehicle(compatibility: string | undefined, vehicle: Vehicle): boolean {
  if (!compatibility) return false;
  const words = (value: string) => clean(value).replace(/[^a-z0-9]+/g, " ").trim();
  const model = words(`${vehicle.make} ${vehicle.model}`);
  return compatibility.split(/[,;\n]/).some((entry) => {
    const claim = words(entry);
    return claim === model || (claim.startsWith(`${model} `) && /^(?:\d{4}|petrol|diesel|hybrid|electric|cng)\b/.test(claim.slice(model.length + 1)));
  });
}
