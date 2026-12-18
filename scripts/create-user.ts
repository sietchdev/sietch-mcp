// Creates an account and prints its API token once.
// Usage: pnpm user:create <name> [email]
import { loadConfig } from "../src/config.js";
import { openStore } from "../src/boot.js";
import { AuthStore, normaliseEmail } from "../src/auth/store.js";

const name = process.argv[2];
if (!name) {
  console.error("usage: pnpm user:create <name> [email]");
  process.exit(1);
}
const store = openStore(loadConfig());
const user = store.createUser(name);
const email = process.argv[3] ? normaliseEmail(process.argv[3]) : null;
if (process.argv[3] && !email) {
  console.error(`not an email address: ${process.argv[3]}`);
  process.exit(1);
}
if (email) new AuthStore(store).setEmail(user.id, email);
const token = store.issueToken(user.id, "cli");
store.close();
console.log(`user   ${user.name} (${user.id})${email ? ` <${email}>` : ""}`);
console.log(`token  ${token}`);
console.log("The token is shown once. Store it in your MCP client config as a Bearer token.");
