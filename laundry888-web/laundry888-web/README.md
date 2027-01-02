# 888 Laundry Mart (HTML, CSS, JavaScript and SQLite)

A web app for the laundry. Customers log in to book pickups and follow their orders step by step, and employees update each order as it moves through the shop.

- **Front end:** plain HTML, CSS and JavaScript in `public/`. No frameworks.
- **Server:** Node.js with Express (`server.js`). It saves everything and checks who is allowed to do what.
- **Database:** one SQLite file, `data/laundry.db`. It is created with your price list the first time you run `npm run setup` or `npm start`. The tables are described in `schema.sql`.

## What it does

**Customers**
- **Pickup times follow your working hours:** Monday to Saturday 8:00 am to 8:30 pm, Sunday 8:00 am to 2:00 pm. Customers pick a time from a list of open half-hour slots. Past dates and times can't be chosen, and after closing time the earliest pickup is the next day. Staff pickup and delivery times are checked the same way. A delivery must be after its pickup: staff can't save it otherwise, and a customer can't move the pickup past the delivery time the shop has set. To change the hours, edit `HOURS` in `lib/logic.js`.
- **Book without an account:** name, phone, location, day and time, and items. They get an order number to follow the order on the **Track** page. The booking form reminds them that without an account they miss member offers.
- **Free account (phone number + password):** book faster, see every order step by step (Pending → Confirmed → Picked up → In queue → Spotting → Washing → Drying → Ready → En route → Delivered), and use member-only offers.

**Made easy for customers**
- **Plain words:** customers see "Booking received", "Pickup confirmed", "Removing stains", "On the way to you" and so on. The shop's own words (Pending, Spotting, En route) are for staff only.
- **"Not sure how much? We'll weigh it":** customers can book without knowing kilos. The order is flagged for staff to weigh and price at pickup.
- **Change or cancel:** until the laundry is picked up, customers can cancel or move the pickup themselves from My orders. A moved pickup goes back to waiting for your confirmation.
- **Guests keep their booking:** after booking as a guest, signing up on the same phone with the same number saves that booking into the new account. Someone signing up with that number on another phone does not get it.
- **Forgotten password:** the customer presses **Forgot your password?** on the login page and enters their phone number. If the account has an email, the app sends a 6-digit code there, and the customer types it with a new password. A code works once, for 10 minutes and 5 tries. Customers give an email when they sign up (optional), or add it under My details with their current password. Without an email they call the shop: the owner presses **Reset password** on the Customers page and reads the temporary password out. Every password box has a Show button.
- **Track:** the Track page remembers the order just booked on that phone, and the receipt prints the Track address once the site is online (a `localhost` or Wi-Fi address is left off, because customers can't open it).
- **Fair limits:** guest bookings are limited per phone number (6 a day), not per internet address, so customers sharing mobile data aren't blocked.

**Order texts**
- When a customer books online, the app texts the delivery person and the owner at once. The delivery person gets the pickup time, order number, location, house, floor and door number: no name, phone number or link. The owner gets the order number, customer, pickup time and a link.
- When an employee adds an order, only the owner gets a text. Orders the owner adds send none.
- The owner sets both phone numbers under **Order texts**, sends a test text there, and sees why a text failed. Each text is kept to 160 characters, so it is charged once. A failed text never stops a booking. At most 100 online orders a day are texted, so fake bookings can't use up the credit.

**WhatsApp**
- The owner presses **Set up WhatsApp** under Order texts. The app then sends from Mobile Sasa's shared number (or the shop's own, once registered there) and sends its messages to WhatsApp for approval. They start by themselves once approved. The wording is in `lib/whatsapp.js`.
- New online pickups go to the delivery person on WhatsApp instead of by text. If WhatsApp isn't approved, refuses the message or can't deliver it, the text is sent.
- The owner gets every order that texts them on WhatsApp too. The text is always sent.
- After an update adds a message, press **Send missing messages for approval** there.
- The first time an order becomes Ready, the customer is told on WhatsApp, if they agreed: a tick box on the booking form, under My details, on the owner's Customers page and on New order. Otherwise staff are reminded to call. If the message is refused, or reported as not delivered within about 6 minutes, the order shows **Call the customer** until someone presses **I've called them**.

**Employees** (staff login)
- See **only orders that aren't delivered yet**: In progress, New bookings, Drying and folding, and Ready. Finished orders disappear from their view. **In progress** lists the first order counted at the top, the order clothes go on the line; correcting a count keeps its place, and orders not counted yet are at the bottom.
- **Drying and folding** (between New bookings and Ready) lists every order at the Drying step, first spotted at the top. Tick **Aired on the first line** to record which part of the line the clothes are on. Customers don't see it.
- Move orders through the steps ("Mark as …", undo, jump to a step), and see pickups and deliveries for the day.
- **Clothes count:** on each order, note how many pieces came in: shirts and tops, trousers and bottoms, socks (pairs), odd socks, towels, bedding, curtains, duvets, mats, shoes (pairs), bags and carpets. The app saves who counted and when. Customers see the count in their account and on the Track page, and it prints on the receipt. The order list shows "Not counted yet" until it's done.
- **Payments:** they see each order's bill and balance, open the **Unpaid** list (including delivered orders that still owe), print receipts and record M-Pesa or cash payments. Each payment is saved with their name as "Confirmed by" and they can't change or delete it.
- **Receipts:** press **Receipt** on an order. It prints in the 888 colours with its own receipt number (RCT-00001, RCT-00002 and so on), given the first time it is printed. Printing again keeps the number and shows the latest payments. It fits 80 mm receipt paper and A4 or A5, and stays readable in black and white. The name, phone and location come from the `BUSINESS_` settings below.
- **No shop money:** they don't see the Money page, daily or monthly totals, expenses, profit, the customer list, prices, offers or staff. They can't change delivery fees or discounts, change a bill once the shop has priced it, or cancel orders. Items a customer typed while booking online are only an estimate, so an employee can correct them once, before spotting starts.
- Can enter orders only for customers already on the list, found with the **Find a returning customer** search (code name, name or phone). They **can't add customers or staff**, and the search shows only a few matches with the phone partly hidden (••• ••• 678).
- **Customer code names:** employees and the owner can give a customer a short code such as MAMA-JOY or OLD-7, from the order page. Codes are unique, only staff see them, and they make returning customers who call in quick to find.

**Owner (admin) only**
- **Customers:** the full list with name, phone, building or location, and orders. Add and edit customers, and see who wants offers.
- **Staff:** the list of employees; add them, change their passwords or switch them off.
- **Money:** today and this month, M-Pesa vs cash, the last 14 days, who still owes, every payment, totals confirmed by each person (to spot a wrong M-Pesa code and who entered it), plus expenses and profit for the month.
- **Check codes:** every M-Pesa code recorded since 1 January 2027 is checked against the owner's own M-PESA and I&M Bank messages. A code is flagged **To confirm** when no money-in message has it, more or less money came in than was recorded, the order is paid above its bill, the money was sent back, or the same money is recorded twice (I&M messages have two codes). The owner then answers, with a note if useful. **Legit** counts the payment even if no message has the code. **Fake** takes it off every total and shows the order as unpaid, until the owner marks it legit; if the money turns up in a message later, it is flagged again. Cash has no code: it is listed there and never flagged. An order paid below its bill stays under **Still owed** as before. Flags clear by themselves when the message arrives. Any code can be looked up, whether or not it is on an order.
  - **Getting messages in:** an Android phone can send them by itself with the free app SMS to URL Forwarder and a key made on the page (the key can only add messages, never read them), or the owner pastes them, or chooses an SMS Backup & Restore file.
  - **What is kept:** only messages from the senders M-PESA and I&M Bank, from 2027, that say money came in or was sent back. Money the owner sends, ordinary phone numbers, one-time passwords and older messages are never stored. Messages are in the database, so they are also in its daily copies.
- **Expenses:** record rent, water, electricity, detergent, salaries, transport, repairs and other costs. See the month's money in, expenses and profit, with a breakdown by category.
- **Payments, prices and offers:** record payments (each one is stamped "Confirmed by" with the name of the account that was logged in, shown on the order, the Money page and the receipt), print receipts, edit prices, create offers, see finished orders and cancel orders.

- **Final price for a customer who bargains:** open the order and press **Lower final price** under the bill. The price list stays the same. Only the owner sees the normal total, how much it was lowered, by whom and when; **Back to normal total** undoes it. Employees, the customer and the receipt show the items without prices and only the final total, because item prices would add up to the old one. Still owed, daily totals and the 14-day graph follow the final price. If the customer had already paid more, the difference counts as given back and comes off the day it was paid. Changing the items, delivery fee or discount afterwards removes the final price, so set it again.
- **Delete an order:** open it, at any step, and hold **Hold to delete order**. It leaves every list, the customer's account and Track, and its payments leave the Money totals. Nothing is erased: the order is archived in the database, its number is never used again, and its M-Pesa code can be entered on another order.
- **Deleted orders:** the archive, with each order's items, payments, history, and who deleted it and when. The owner must also enter the **Root_Admin** login to open it. It locks again after 15 minutes, or at once with **Lock**. Five wrong tries lock it for 15 minutes.

## Run it on your Windows computer

1. Install **Node.js 22 LTS or newer** from nodejs.org. Version 24 LTS is a good choice.
2. Unzip this folder and open **Git Bash** in it.
3. Run:

```bash
npm install        # downloads Express (one time)
npm run setup      # creates your owner login (asks for a username and password)
npm start
```

4. Open http://localhost:3000. Log in at http://localhost:3000/login with the owner username you chose. Your phone can open it too if it's on the same Wi-Fi: use your computer's IP address, for example `http://192.168.1.20:3000`.

Run the automatic checks with `npm test`. They use a temporary database and never touch `data/laundry.db`.

## Speed

Tested with a year of a busy shop (14,600 orders, 3,000 customers, 145,000 status changes):

| Screen | Time on the server | Download on a phone |
|---|---|---|
| Home page | 4 ms | 3 KB |
| Customer: My orders | 4 ms | small |
| Staff: Orders in progress | 11 ms | about 3 KB |
| Owner: Finished / Unpaid (200 shown) | 12–30 ms | about 6 KB |
| Owner: Money | about 100 ms | about 1 KB |

It handles well over 1,000 page loads a second. Logins check passwords on a background thread, so many people logging in at once doesn't slow the site for everyone else. Responses are compressed for mobile data.

## The database

- `data/laundry.db` is the only place your orders, customers and payments live.
- **Automatic backups:** while the app runs, it saves a full copy once a day to `data/backups/` and keeps the last 14 days. Those copies are on the same computer, so also copy the `backups` folder to Google Drive or a flash disk every week. If the computer dies, that copy is your business.
- **Never copy or replace `laundry.db` by itself while the app is running.** Recent records can still be in `laundry.db-wal` next to it. Use the files in `data/backups/`.
- The database is not saved to Git, because it holds customers' phone numbers and orders.
- **Daily copy in Google Drive:** the script in `scripts/google-drive-backup/` runs in the owner's Google account, fetches a full copy every evening and keeps the last 60. Google emails the owner if a copy fails. It needs the same secret here (`BACKUP_TOKEN`) and in the script.
- **To restore:** stop the app, replace `data/laundry.db` with a backup file (renamed to `laundry.db`), delete `laundry.db-wal` and `laundry.db-shm` if they are there, and start it again.
- You can open it with the free **DB Browser for SQLite** to look at tables or export to Excel. Don't edit orders there while the app is running.
- Money is stored in whole shillings. Times are saved in UTC and shown in Nairobi time.

## Settings

Optional environment variables (set them before `npm start`):

| Variable | What it does | Default |
|---|---|---|
| `PORT` | Web port | `3000` |
| `DB_FILE` | Path of the database file | `data/laundry.db` |
| `BUSINESS_NAME`, `BUSINESS_PHONE`, `BUSINESS_LOCATION` | Shown on some pages and the receipt | 888 Laundry Mart, 0769404327, Zimmerman, Nairobi |
| `ROOT_ADMIN_PASSWORD` | Password of the Root_Admin login that opens Deleted orders | none, so Deleted orders can't be opened |
| `BACKUP_TOKEN` | Secret of at least 32 characters that lets the Google Drive script fetch a daily copy | none, so nothing can fetch it |
| `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` | The mailbox that sends password codes: its server, full address and password | none, so customers call the shop |
| `SMTP_PORT` | `587`, or `465` if the provider says so. Always encrypted | 587 |
| `SMS_TOKEN` | Mobile Sasa API token for the texts and WhatsApp messages; it needs the message and the WhatsApp permissions | none, so no texts are sent |
| `SMS_SENDER` | Sender name shown on those texts | `MOBILESASA`, the shared name |
| `COOKIE_SECURE` | Set to `1` when the site runs on https | off |

`npm start` also reads them from a file named `.env` next to `server.js`, one `NAME=value` per line. That file is never saved to Git.

**Root_Admin** is created in the database the first time the app starts with `ROOT_ADMIN_PASSWORD` set. To change its password, change it in `.env` and restart. Only a hash is stored in the database. Never put the password in the code: the GitHub repository is public.

## Put it online

Any host that runs Node.js and keeps files between restarts will work, for example a small VPS, Railway or Render with a disk. The database file must not be wiped on each deploy. Run `npm install`, `npm run setup` once, then `npm start`. Put it behind https and set `COOKIE_SECURE=1`.

**cPanel (Setup Node.js App):** choose Node 22.13 or newer, set the application root to this folder (keep it outside `public_html`) and the startup file to `app.cjs`. The host loads that file itself, so `server.js` won't start there. `app.cjs` also reads `.env`.

## Security built in

- Passwords are stored as scrypt hashes, never as plain text. Login cookies are HttpOnly, and their session keys are stored hashed.
- After 8 wrong passwords, that login is locked for 15 minutes.
- Customers can only ever see their own orders. Employees can't open owner pages. Every rule is checked on the server, not just hidden in the page.
- Changes are only accepted from the app's own pages, which blocks forms on other websites. Everything shown on a page is escaped, so typed-in text can't run as code.

## Files

```
server.js            web server and all API routes
app.cjs              startup file for cPanel hosting
lib/db.js            opens data/laundry.db and loads the price list
lib/logic.js         order steps, totals, offers, order numbers
lib/mail.js          sends password codes by email
lib/sms.js           texts the delivery person and the owner about new orders
lib/bank.js          reads M-PESA and I&M messages and checks payment codes against them
lib/whatsapp.js      WhatsApp messages and their wording
lib/auth.js          passwords, login sessions, who can do what
schema.sql           the database tables
scripts/setup.js     npm run setup: creates the owner login
public/              the pages: index, login, signup, account, track, staff
public/css/style.css the 888 colours and layout
public/js/           the page scripts (common.js is shared, motion.js holds the transitions, receipt.js the printed receipt)
tests/api.test.js    automatic checks (npm test)
data/laundry.db      the database (created on first run, never saved to Git)
```

## Later

- M-Pesa Express (STK push), so customers can pay from a prompt on their phone.
- SMS codes at sign-up to prove a phone number belongs to the person.
