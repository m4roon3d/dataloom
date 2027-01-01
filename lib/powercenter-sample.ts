/** An invented PowerCenter export in the POWERMART layout: shipments joined to loads, a carrier lookup, cleansing, a filter and an update strategy. */
const field = (tag: "SOURCEFIELD" | "TARGETFIELD", i: number, name: string, type: string, p: number, s = 0, key = "NOT A KEY", nullable = "NULL", ref = "") =>
  `<${tag} BUSINESSNAME="" DATATYPE="${type}" DESCRIPTION="" FIELDNUMBER="${i}" ${tag === "SOURCEFIELD" ? 'FIELDPROPERTY="0" FIELDTYPE="ELEMITEM" HIDDEN="NO" ' : ""}KEYTYPE="${key}" NAME="${name}" NULLABLE="${nullable}" PICTURETEXT="" PRECISION="${p}" ${ref}SCALE="${s}"/>`;
const port = (name: string, type: string, p: number, s: number, kind: string, expr = "") => `<TRANSFORMFIELD DATATYPE="${type}" DEFAULTVALUE="" DESCRIPTION="" ${expr ? `EXPRESSION="${expr.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")}" EXPRESSIONTYPE="GENERAL" ` : ""}NAME="${name}" PICTURETEXT="" PORTTYPE="${kind}" PRECISION="${p}" SCALE="${s}"/>`;
const attr = (n: string, v: string) => `<TABLEATTRIBUTE NAME="${n}" VALUE="${v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")}"/>`;
const trans = (name: string, type: string, ports: string[], attrs: string[] = []) => `<TRANSFORMATION DESCRIPTION="" NAME="${name}" OBJECTVERSION="1" REUSABLE="NO" TYPE="${type}" VERSIONNUMBER="1">${ports.join("")}${attrs.join("")}</TRANSFORMATION>`;
const inst = (name: string, type: string, kind = "TRANSFORMATION", extra = "") => `<INSTANCE DESCRIPTION="" NAME="${name}" ${kind === "TRANSFORMATION" ? 'REUSABLE="NO" ' : ""}TRANSFORMATION_NAME="${name}" TRANSFORMATION_TYPE="${type}" TYPE="${kind}"${extra ? `>${extra}</INSTANCE>` : "/>"}`;
const TYPE_OF: Record<string, string> = { SHIPMENT_HDR: "Source Definition", LOAD_PLAN: "Source Definition", SQ_SHIPMENT: "Source Qualifier", EXP_CLEANSE: "Expression", LKP_CARRIER: "Lookup Procedure", FIL_VALID: "Filter", UPD_SHIPMENT: "Update Strategy", DW_SHIPMENT: "Target Definition" };
const wire = (from: string, to: string, ...pairs: string[]) =>
  pairs.map((p) => {
    const [a, b = a] = p.split(">");
    return `<CONNECTOR FROMFIELD="${a}" FROMINSTANCE="${from}" FROMINSTANCETYPE="${TYPE_OF[from]}" TOFIELD="${b}" TOINSTANCE="${to}" TOINSTANCETYPE="${TYPE_OF[to]}"/>`;
  }).join("");

const sq = ["SHIPMENT_ID", "ORDER_REF", "STATUS_CD", "CREATED_TXT", "WEIGHT_KG", "FREIGHT_AMT", "CARRIER_ID", "MODE_CD", "UPDATED_AT"];
const passed = ["SHIPMENT_ID", "ORDER_REF_OUT", "STATUS_OUT", "CREATED_AT", "WEIGHT_TONNES", "FREIGHT_AMT", "MODE_NAME", "SIZE_BAND", "UPDATED_AT", "CARRIER_NAME", "SCAC"];

export const POWERCENTER_SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE POWERMART SYSTEM "powrmart.dtd">
<POWERMART CREATION_DATE="11/02/2026 09:30:00" REPOSITORY_VERSION="189.98">
<REPOSITORY NAME="REP_DEMO" VERSION="189" CODEPAGE="UTF-8" DATABASETYPE="Oracle">
<FOLDER NAME="TMS_DW" GROUP="" OWNER="demo" SHARED="NOTSHARED" DESCRIPTION="">
<SOURCE BUSINESSNAME="" DATABASETYPE="Oracle" DBDNAME="TMS" DESCRIPTION="Shipment header" NAME="SHIPMENT_HDR" OBJECTVERSION="1" OWNERNAME="TMS" VERSIONNUMBER="1">${[
  field("SOURCEFIELD", 1, "SHIPMENT_ID", "number(p,s)", 15, 0, "PRIMARY KEY", "NOTNULL"), field("SOURCEFIELD", 2, "LOAD_ID", "number(p,s)", 15, 0, "FOREIGN KEY", "NULL", 'REFERENCEDDBD="TMS" REFERENCEDFIELD="LOAD_ID" REFERENCEDTABLE="LOAD_PLAN" '),
  field("SOURCEFIELD", 3, "ORDER_REF", "varchar2", 30), field("SOURCEFIELD", 4, "STATUS_CD", "varchar2", 2), field("SOURCEFIELD", 5, "CREATED_TXT", "varchar2", 14), field("SOURCEFIELD", 6, "WEIGHT_KG", "number(p,s)", 12, 2), field("SOURCEFIELD", 7, "FREIGHT_AMT", "number(p,s)", 12, 2), field("SOURCEFIELD", 8, "UPDATED_AT", "date", 19),
].join("")}</SOURCE>
<SOURCE BUSINESSNAME="" DATABASETYPE="Oracle" DBDNAME="TMS" DESCRIPTION="Planned loads" NAME="LOAD_PLAN" OBJECTVERSION="1" OWNERNAME="TMS" VERSIONNUMBER="1">${[field("SOURCEFIELD", 1, "LOAD_ID", "number(p,s)", 15, 0, "PRIMARY KEY", "NOTNULL"), field("SOURCEFIELD", 2, "CARRIER_ID", "number(p,s)", 15), field("SOURCEFIELD", 3, "MODE_CD", "varchar2", 3)].join("")}</SOURCE>
<TARGET BUSINESSNAME="" CONSTRAINT="" DATABASETYPE="Oracle" DESCRIPTION="Shipment fact in the warehouse" NAME="DW_SHIPMENT" OBJECTVERSION="1" TABLEOPTIONS="" VERSIONNUMBER="1">${[
  field("TARGETFIELD", 1, "SHIPMENT_KEY", "number(p,s)", 15, 0, "PRIMARY KEY", "NOTNULL"), field("TARGETFIELD", 2, "ORDER_REF", "varchar2", 30), field("TARGETFIELD", 3, "STATUS", "varchar2", 20), field("TARGETFIELD", 4, "CREATED_AT", "date", 19), field("TARGETFIELD", 5, "WEIGHT_TONNES", "number(p,s)", 12, 3), field("TARGETFIELD", 6, "FREIGHT_AMOUNT", "number(p,s)", 12, 2),
  field("TARGETFIELD", 7, "MODE_NAME", "varchar2", 20), field("TARGETFIELD", 8, "SIZE_BAND", "varchar2", 10), field("TARGETFIELD", 9, "CARRIER_NAME", "varchar2", 100), field("TARGETFIELD", 10, "SCAC", "varchar2", 4), field("TARGETFIELD", 11, "SOURCE_SYSTEM", "varchar2", 10), field("TARGETFIELD", 12, "UPDATED_AT", "date", 19),
].join("")}</TARGET>
<MAPPING DESCRIPTION="Loads shipments with their carrier" ISVALID="YES" NAME="m_LOAD_DW_SHIPMENT" OBJECTVERSION="1" VERSIONNUMBER="1">
${trans("SQ_SHIPMENT", "Source Qualifier", sq.map((f) => port(f, "string", 30, 0, "INPUT/OUTPUT")), [attr("Sql Query", ""), attr("User Defined Join", "SHIPMENT_HDR.LOAD_ID = LOAD_PLAN.LOAD_ID"), attr("Source Filter", "SHIPMENT_HDR.FREIGHT_AMT > 0"), attr("Select Distinct", "NO")])}
${trans("EXP_CLEANSE", "Expression", [
  port("SHIPMENT_ID", "decimal", 15, 0, "INPUT/OUTPUT", "SHIPMENT_ID"), port("ORDER_REF", "string", 30, 0, "INPUT"), port("STATUS_CD", "string", 2, 0, "INPUT"), port("CREATED_TXT", "string", 14, 0, "INPUT"), port("WEIGHT_KG", "decimal", 12, 2, "INPUT"), port("FREIGHT_AMT", "decimal", 12, 2, "INPUT/OUTPUT", "FREIGHT_AMT"), port("MODE_CD", "string", 3, 0, "INPUT"), port("UPDATED_AT", "date/time", 29, 9, "INPUT/OUTPUT", "UPDATED_AT"),
  port("v_TONNES", "decimal", 12, 3, "LOCAL VARIABLE", "ROUND(IIF(ISNULL(WEIGHT_KG), 0, WEIGHT_KG) / 1000, 3)"), port("ORDER_REF_OUT", "string", 30, 0, "OUTPUT", "UPPER(LTRIM(RTRIM(ORDER_REF)))"), port("STATUS_OUT", "string", 20, 0, "OUTPUT", "DECODE(STATUS_CD, 'X3', 'At pickup', 'AF', 'Departed', 'D1', 'Delivered', 'In transit')"), port("CREATED_AT", "date/time", 29, 9, "OUTPUT", "TO_DATE(CREATED_TXT, 'YYYYMMDDHH24MISS')"), port("WEIGHT_TONNES", "decimal", 12, 3, "OUTPUT", "v_TONNES"),
  port("MODE_NAME", "string", 20, 0, "OUTPUT", "IIF(MODE_CD = 'TL', 'Truckload', IIF(IN(MODE_CD, 'LTL', 'PTL'), 'Part load', 'Other'))"), port("SIZE_BAND", "string", 10, 0, "OUTPUT", "IIF(v_TONNES >= 15, 'heavy', IIF(v_TONNES >= 5, 'medium', 'light'))"), port("SOURCE_SYSTEM", "string", 10, 0, "OUTPUT", "'TMS'"),
])}
${trans("LKP_CARRIER", "Lookup Procedure", [port("IN_CARRIER_ID", "decimal", 15, 0, "INPUT"), port("CARRIER_ID", "decimal", 15, 0, "LOOKUP"), port("CARRIER_NAME", "string", 100, 0, "LOOKUP/OUTPUT"), port("SCAC", "string", 4, 0, "LOOKUP/OUTPUT")], [attr("Lookup Sql Override", ""), attr("Lookup table name", "CARRIER_MASTER"), attr("Lookup condition", "CARRIER_ID = IN_CARRIER_ID"), attr("Lookup policy on multiple match", "Use First Value")])}
${trans("FIL_VALID", "Filter", [...passed, "SOURCE_SYSTEM"].map((f) => port(f, "string", 30, 0, "INPUT/OUTPUT")), [attr("Filter Condition", "NOT ISNULL(SHIPMENT_ID) AND NOT ISNULL(CREATED_AT)")])}
${trans("UPD_SHIPMENT", "Update Strategy", [...passed, "SOURCE_SYSTEM"].map((f) => port(f, "string", 30, 0, "INPUT/OUTPUT")), [attr("Update Strategy Expression", "DD_UPDATE")])}
${inst("DW_SHIPMENT", "Target Definition", "TARGET")}${inst("SHIPMENT_HDR", "Source Definition", "SOURCE")}${inst("LOAD_PLAN", "Source Definition", "SOURCE")}${inst("SQ_SHIPMENT", "Source Qualifier", "TRANSFORMATION", '<ASSOCIATED_SOURCE_INSTANCE NAME="SHIPMENT_HDR"/><ASSOCIATED_SOURCE_INSTANCE NAME="LOAD_PLAN"/>')}${inst("EXP_CLEANSE", "Expression")}${inst("LKP_CARRIER", "Lookup Procedure")}${inst("FIL_VALID", "Filter")}${inst("UPD_SHIPMENT", "Update Strategy")}
${wire("SHIPMENT_HDR", "SQ_SHIPMENT", "SHIPMENT_ID", "ORDER_REF", "STATUS_CD", "CREATED_TXT", "WEIGHT_KG", "FREIGHT_AMT", "UPDATED_AT")}${wire("LOAD_PLAN", "SQ_SHIPMENT", "CARRIER_ID", "MODE_CD")}
${wire("SQ_SHIPMENT", "EXP_CLEANSE", "SHIPMENT_ID", "ORDER_REF", "STATUS_CD", "CREATED_TXT", "WEIGHT_KG", "FREIGHT_AMT", "MODE_CD", "UPDATED_AT")}${wire("SQ_SHIPMENT", "LKP_CARRIER", "CARRIER_ID>IN_CARRIER_ID")}
${wire("EXP_CLEANSE", "FIL_VALID", ...passed.filter((x) => x !== "CARRIER_NAME" && x !== "SCAC"), "SOURCE_SYSTEM")}${wire("LKP_CARRIER", "FIL_VALID", "CARRIER_NAME", "SCAC")}
${wire("FIL_VALID", "UPD_SHIPMENT", ...passed, "SOURCE_SYSTEM")}
${wire("UPD_SHIPMENT", "DW_SHIPMENT", "SHIPMENT_ID>SHIPMENT_KEY", "ORDER_REF_OUT>ORDER_REF", "STATUS_OUT>STATUS", "CREATED_AT", "WEIGHT_TONNES", "FREIGHT_AMT>FREIGHT_AMOUNT", "MODE_NAME", "SIZE_BAND", "CARRIER_NAME", "SCAC", "SOURCE_SYSTEM", "UPDATED_AT")}
</MAPPING>
</FOLDER>
</REPOSITORY>
</POWERMART>
`;
