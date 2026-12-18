// Issues an API token for an existing account, found by email. Prints only the token.
// Usage: pnpm tsx scripts/issue-token.ts <email> [label]
import { loadConfig } from "../src/config.js";
import { openStore } from "../src/boot.js";
import { AuthStore, normaliseEmail } from "../src/auth/store.js";

const email = normaliseEmail(process.argv[2] ?? "");
if (!email) {
  console.error("usage: pnpm tsx scripts/issue-token.ts <email> [label]");
  process.exit(1);
}
const store = openStore(loadConfig());
const user = new AuthStore(store).userByEmail(email);
if (!user) {
  console.error(`no account for ${email}`);
  process.exit(1);
}
console.log(store.issueToken(user.id, process.argv[3] ?? "cli"));
store.close();
