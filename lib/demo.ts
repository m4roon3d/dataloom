import type { Mapping } from "./mapping";

/** Two linked mappings for the Logistics TMS sample: raw 214 messages → shipment_events → shipment_tracking. */
export function demoMappings(ids: [string, string], now = Date.now()): [Mapping, Mapping] {
  const hist = { from: "valid_from", to: "valid_to", current: "is_current" };
  return [
    {
      id: ids[0], name: "EDI 214 to shipment_events", target: "shipment_events", driver: "edi_214_status", updatedAt: now,
      load: { mode: "merge", keys: ["event_id"], order: "event_at", ...hist },
      filter: "d.status_at IS NOT NULL", filterLang: "duckdb",
      rows: [
        { target: "event_id", source: "d::isa_control_no", rule: "cast", arg: "", note: "One status per interchange, so ISA13 identifies the event" },
        { target: "shipment_id", source: "d::shipment_id", rule: "cast", arg: "", note: "B10-02 shipment ID from the carrier" },
        { target: "edi_status_code", source: "d::status_code", rule: "upper", arg: "", note: "AT7-01; carriers send mixed case" },
        { target: "reason_code", source: "d::reason_code", rule: "default", arg: "NS", note: "AT7-02; NS (normal status) when blank" },
        { target: "event_at", source: "d::status_at", rule: "direct", arg: "", note: "AT7-05 and AT7-06, local to the event city" },
        { target: "city", source: "d::city", rule: "trim", arg: "", note: "MS1-01" },
      ],
    },
    {
      id: ids[1], name: "Latest status per shipment", target: "shipment_tracking", driver: "shipment_events", updatedAt: now + 1,
      load: { mode: "merge", keys: ["shipment_id"], order: "last_event_at", ...hist },
      rows: [
        { target: "shipment_id", source: "d::shipment_id", rule: "direct", arg: "", note: "" },
        { target: "order_ref", source: "d>shipment_id::order_ref", rule: "trim", arg: "", note: "" },
        { target: "carrier_name", source: "d>shipment_id>load_id>carrier_id::carrier_name", rule: "trim", arg: "", note: "Carrier on the planned load" },
        { target: "equipment_type", source: "d>shipment_id>load_id::equipment_type", rule: "direct", arg: "", note: "" },
        { target: "last_status_code", source: "d::edi_status_code", rule: "upper", arg: "", note: "The newest event wins" },
        { target: "last_city", source: "d::city", rule: "trim", arg: "", note: "" },
        { target: "last_event_at", source: "d::event_at", rule: "direct", arg: "", note: "Decides which event is the newest" },
        { target: "is_delivered", source: "d::edi_status_code", rule: "custom", arg: "CASE WHEN UPPER({src}) = 'D1' THEN TRUE ELSE FALSE END", note: "D1 means unloading is complete", lang: "duckdb" },
      ],
    },
  ];
}
