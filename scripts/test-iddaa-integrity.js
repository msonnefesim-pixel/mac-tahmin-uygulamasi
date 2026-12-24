const fs = require("fs");
const vm = require("vm");
const source = fs.readFileSync("index.html", "utf8");
assert(!source.includes("RESMÎ ORAN BEKLEYEN MAÇLAR"), "Pending official-odds fixtures must stay hidden from users");
assert(!source.includes("Oran bekleyen:"), "Pending official-odds count must stay hidden from users");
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
  "iddaaNameSimilarity", "iddaaBestMatch", "iddaaOdds", "predictionMarketPick"];
const context = { console };
vm.createContext(context);
vm.runInContext(names.map(extract).join("\n") +
  "\nthis.api={iddaaNameSimilarity,iddaaBestMatch,iddaaOdds,predictionMarketPick};", context);
const api = context.api;
function assert(ok, message) { if (!ok) throw new Error(message); }
assert(api.iddaaNameSimilarity("Dinamo City", "Dinamo Tirana") === 1, "Dinamo City alias failed");
assert(api.iddaaNameSimilarity("Al Ahly", "El Ahly (MISIR)") === 1, "Al Ahly alias failed");
assert(api.iddaaNameSimilarity("Ceramica Cleopatra", "Ceramica Cleopatra") === 1, "Exact team name failed");
const aliasPairs = [
  ["Dodoma Jiji", "Dodoma FC"], ["Young Africans", "Young Africans SC"],
  ["Teuta", "Teuta"], ["Egnatia", "KF Egnatia Rrogozhine"], 
  ["Raja Casablanca", "R Casablanca"], ["Wydad AC", "Wydad"],
  ["Tru-Juice", "Tru-Juice FC"], ["Montego Bay", "Montego Bay United"],
  ["Molynes", "Molynes United FC"], ["Chapelton", "Chapelton Maroons FC"]
];
for (const [fixture, bulletin] of aliasPairs) {
  assert(api.iddaaNameSimilarity(fixture, bulletin) >= 0.99,
    "Official club alias failed: " + fixture + " / " + bulletin);
}
assert(api.iddaaNameSimilarity("Molynes United", "Chapelton") < 0.78, "Unrelated teams look too similar");

const date = "2026-12-24";
const kickoff = Date.parse("2026-12-24T19:00:00+03:00");
const fixtureCases = [
  ["Dodoma Jiji", "Young Africans", "Dodoma FC", "Young Africans SC"],
  ["Teuta", "Egnatia", "Teuta", "KF Egnatia Rrogozhine"],
  ["Raja Casablanca", "Wydad AC", "R Casablanca", "Wydad"],
  ["Molynes", "Chapelton", "Molynes United FC", "Chapelton Maroons FC"],
  ["Tru-Juice", "Montego Bay", "Tru-Juice FC", "Montego Bay United"]
];
for (const [home, away, bulletinHome, bulletinAway] of fixtureCases) {
  const event = { date, home: bulletinHome, away: bulletinAway, kickoff };
  const found = api.iddaaBestMatch("fixture", date, home, away, kickoff,
    [event], x => x.date, x => x.home, x => x.away, x => x.kickoff);
  assert(found === event, "Official fixture match failed: " + home + " / " + away);
}
const wrongOpponent = { date, home: "Molynes United", away: "Chapelton Maroons", kickoff };
assert(api.iddaaBestMatch("fixture", date, "Molynes", "Harbour View", kickoff,
  [wrongOpponent], x => x.date, x => x.home, x => x.away, x => x.kickoff) === null,
  "A different opponent was incorrectly matched");
assert(api.iddaaBestMatch("fixture", "2026-12-26", "Molynes", "Chapelton", kickoff,
  [wrongOpponent], x => x.date, x => x.home, x => x.away, x => x.kickoff) === null,
  "A fixture outside the date window was incorrectly matched");
const lateEvent = { ...wrongOpponent, kickoff: kickoff + 19 * 60 * 60 * 1000 };
assert(api.iddaaBestMatch("fixture", date, "Molynes", "Chapelton", kickoff,
  [lateEvent], x => x.date, x => x.home, x => x.away, x => x.kickoff) === null,
  "A fixture with an incompatible kickoff time was incorrectly matched");
const duplicateEvents = [wrongOpponent, { ...wrongOpponent }];
assert(api.iddaaBestMatch("fixture", date, "Molynes", "Chapelton", kickoff,
  duplicateEvents, x => x.date, x => x.home, x => x.away, x => x.kickoff) === null,
  "Ambiguous duplicate fixtures were not rejected");
const valid = { o: [{ n: "Üst", odd: 1.85 }, { n: "Alt", odd: 1.95 }] };
assert(api.predictionMarketPick(valid, ["Üst"]).odd === 1.85, "Valid market outcome failed");
const duplicate = { o: [{ n: "Üst", odd: 1.85 }, { n: "Üst", odd: 1.95 }] };
assert(api.predictionMarketPick(duplicate, ["Üst"]) === null, "Duplicate outcomes were not rejected");
const invalid = { o: [{ n: "Üst", odd: 1 }, { n: "Alt", odd: 1.95 }] };
assert(api.predictionMarketPick(invalid, ["Üst"]) === null, "Invalid odds were not rejected");
console.log("IDDAA integrity tests passed.");
