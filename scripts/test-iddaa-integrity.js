const fs = require("fs");
const vm = require("vm");
const source = fs.readFileSync("index.html", "utf8");
function extract(name) {
  const start = source.indexOf("function " + name + "(");
  if (start < 0) throw new Error("Missing function: " + name);
  const brace = source.indexOf("{", start);
  let depth = 0, quote = "", escaped = false;
  for (let i = brace; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "{") depth++;
    if (c === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error("Unclosed function: " + name);
}
const names = ["iddaaNorm", "iddaaTeamKey", "iddaaDateDistance",
  "iddaaNameSimilarity", "iddaaOdds", "predictionMarketPick"];
const context = { console };
vm.createContext(context);
vm.runInContext(names.map(extract).join("\n") +
  "\nthis.api={iddaaNameSimilarity,iddaaOdds,predictionMarketPick};", context);
const api = context.api;
function assert(ok, message) { if (!ok) throw new Error(message); }
assert(api.iddaaNameSimilarity("Dinamo City", "Dinamo Tirana") === 1, "Dinamo City alias failed");
assert(api.iddaaNameSimilarity("Al Ahly", "El Ahly (MISIR)") === 1, "Al Ahly alias failed");
assert(api.iddaaNameSimilarity("Ceramica Cleopatra", "Ceramica Cleopatra") === 1, "Exact team name failed");
const aliasPairs = [
  ["Dodoma Jiji", "Dodoma FC"], ["Young Africans", "Young Africans SC"],
  ["Teuta", "Teuta"], ["Egnatia", "KF Egnatia Rrogozhine"], 
  ["Raja Casablanca", "R Casablanca"], ["Wydad AC", "Wydad"],
  ["Tru-Juice", "Tru-Juice FC"], ["Montego Bay", "Montego Bay United"]
];
for (const [fixture, bulletin] of aliasPairs) {
  assert(api.iddaaNameSimilarity(fixture, bulletin) >= 0.99,
    "Official club alias failed: " + fixture + " / " + bulletin);
}
assert(api.iddaaNameSimilarity("Molynes United", "Chapelton") < 0.94, "False team match was accepted");
const valid = { o: [{ n: "Üst", odd: 1.85 }, { n: "Alt", odd: 1.95 }] };
assert(api.predictionMarketPick(valid, ["Üst"]).odd === 1.85, "Valid market outcome failed");
const duplicate = { o: [{ n: "Üst", odd: 1.85 }, { n: "Üst", odd: 1.95 }] };
assert(api.predictionMarketPick(duplicate, ["Üst"]) === null, "Duplicate outcomes were not rejected");
const invalid = { o: [{ n: "Üst", odd: 1 }, { n: "Alt", odd: 1.95 }] };
assert(api.predictionMarketPick(invalid, ["Üst"]) === null, "Invalid odds were not rejected");
console.log("IDDAA integrity tests passed.");
