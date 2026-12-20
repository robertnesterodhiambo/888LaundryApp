// npm run setup — creates the database (if needed), loads the price list and makes the owner login.
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { openDb, seedPrices } from '../lib/db.js';
import { hashPassword, passwordProblem } from '../lib/auth.js';

const db = openDb();
const added = seedPrices(db);
console.log(added ? `Added ${added} price items.` : 'Price list already loaded.');

const existing = db.prepare("SELECT username FROM users WHERE role = 'owner'").all();
if (existing.length) {
  console.log(`Owner login already exists: ${existing.map((u) => u.username).join(', ')}`);
  console.log('To reset a password, delete data/laundry.db only if you have no real orders yet, or ask for a reset script.');
  process.exit(0);
}

const rl = createInterface({ input: stdin, output: stdout });
console.log('\nCreate the owner login (you). Employees are added later from the Staff page.');
let username;
for (;;) {
  username = (await rl.question('Owner username (e.g. owner): ')).trim().toLowerCase();
  if (/^[a-z][a-z0-9._-]{2,39}$/.test(username)) break;
  console.log('  Use 3–40 letters or numbers, starting with a letter.');
}
const name = (await rl.question('Your name: ')).trim() || 'Owner';
let password;
for (;;) {
  password = await rl.question('Password (at least 8 characters): ');
  const problem = passwordProblem(password, { username, name });
  if (!problem) break;
  console.log('  ' + problem);
}
rl.close();
db.prepare("INSERT INTO users (username, password_hash, role, name) VALUES (?, ?, 'owner', ?)").run(username, await hashPassword(password), name);
console.log(`\nDone. Start the app with: npm start\nThen log in at http://localhost:3000/login as "${username}".`);
