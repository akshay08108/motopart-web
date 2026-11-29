import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesVehicle, productFitment, readVerifiedFitment, sellerListsVehicle } from "../lib/vehicle-fitment.ts";
const swift = { id: "customer-car-123", vehicleModelId: "maruti_suzuki__swift", make: "Maruti Suzuki", model: "Swift", year: 2020 };
test("catalogue model IDs match a customer's independently saved vehicle ID", () => {
  assert.equal(matchesVehicle({ compatibleVehicleIds: ["maruti_suzuki__swift"] }, swift), true);
  assert.equal(matchesVehicle({ compatibleVehicleIds: ["customer-car-123"] }, swift), true);
});
test("model names and entered details never create an unsupported fitment claim", () => {
  assert.equal(matchesVehicle({ compatibleVehicleIds: ["Swift", "2020"] }, swift), false);
  assert.equal(matchesVehicle({ compatibleVehicleIds: ["hyundai__creta"] }, swift), false);
  assert.equal(matchesVehicle({ compatibleVehicleIds: [] }, swift), false);
});
test("unknown vehicles do not match; legacy saved IDs remain supported", () => {
  assert.equal(matchesVehicle({ compatibleVehicleIds: ["maruti_suzuki__swift"] }), false);
  assert.equal(matchesVehicle({ compatibleVehicleIds: ["legacy-car"] }, { id: "legacy-car", make: "Maruti Suzuki", model: "Swift" }), true);
});

test("seller and legacy model matches do not imply exact fitment", () => {
  assert.equal(sellerListsVehicle("Maruti Suzuki Swift 2020–2024 Petrol", swift), true);
  assert.equal(sellerListsVehicle("Maruti Suzuki Swift Dzire 2020", swift), false);
  assert.equal(sellerListsVehicle("Maruti Suzuki Baleno, Honda Swift", swift), false);
  assert.equal(productFitment({ compatibleVehicleIds: [swift.id] }, swift), "model");
  assert.equal(productFitment({ compatibleVehicleIds: [] }, swift), "unknown");
  assert.equal(productFitment({ compatibleVehicleIds: [] }), "noVehicle");
});

test("verified fitment requires exact supplier details including an engine when specified", () => {
  const record = readVerifiedFitment({ vehicleModelId: swift.vehicleModelId, year: 2020, fuel: "Petrol", variant: "VXi", engine: "K12N" });
  const product = { compatibleVehicleIds: [], verifiedFitments: [record] };
  const complete = { ...swift, fuel: "petrol", variant: " VXI ", engine: "k12n" };
  assert.equal(productFitment(product, complete), "verified");
  for (const changes of [{ year: 2021 }, { variant: "ZXi" }, { engine: undefined }, { fuel: "Diesel" }]) {
    assert.equal(productFitment(product, { ...complete, ...changes }), "model");
  }
  assert.equal(productFitment(product, { ...complete, vehicleModelId: "hyundai__creta" }), "unknown");
  assert.equal(readVerifiedFitment({ ...record, variant: "" }), undefined);
});
