import type { Metadata } from "next";
import { HomePage } from "@/components/partx/home-page";

export const metadata: Metadata = {
  title: { absolute: "PartX | Car Spare Parts and Local Auto Parts Stores" },
  description: "Find car spare parts on PartX. Search by part name or number, compare local auto parts stores, and choose pickup or delivery where available.",
  alternates: { canonical: "https://partx.autos/" },
};

export default function Page() {
  return <HomePage />;
}
