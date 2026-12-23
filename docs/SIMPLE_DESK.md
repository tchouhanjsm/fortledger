# FortLedger | The seven-room desk

Decision record • 23 December 2026 • Garh Jaisal Haveli

## What we are building

Replace the handwritten cashbook, vendor slips and online invoice editor with one local record. A person at reception should be able to take a payment, pay a vendor, prepare an invoice or find a restaurant bill without understanding the database. Cashiers go directly to food billing. Respect the existing permissions on every screen and API.

## How to decide what belongs

- Begin with an actual staff task. Add a feature only if it removes repeated entry, prevents a demonstrated mistake or meets a verified obligation.
- Reuse the existing ledger and permissions. Keep technical settings in owner tools. Preserve drafts when changing workspaces.
- Default to the hotel date in India and remember repeat choices where safe. Keep names, dates, room descriptions and nightly prices editable in drafts.
- Measure a repeat expense in 15 seconds, a payment in 10 seconds and a familiar invoice in one minute. These are staff trial targets.
- Keep the long-term menu to Today, Cashbook, Invoices, Restaurant and Reports. Keep bookings reachable. Defer extra analytics, kitchen orders, CRM and housekeeping expansion.

## Money rules

Store amounts in paise. A proforma requests payment. Posting the payment creates the receipt. A room charge increases the balance. Printing, reprinting and conversion never collect money. Keep one request ID across a retry and one voucher number per expense. Correct posted money through a linked reversal with an actor and reason.

Trial case: issue a ₹9,000 proforma, take ₹4,500 by UPI, add ₹1,500 in food to the room and collect ₹6,000 cash at checkout. The balance is zero and receipts total ₹10,500. Pay ₹850 cash for vegetables and reprint the voucher twice. Cash in the drawer has increased by ₹5,150. A transfer between hotel and restaurant tills changes neither sales nor total cash.

## Delivery order

| Stage | Acceptance test | State on this branch |
| --- | --- | --- |
| Daily desk | Reach outstanding stays, expenses, proformas and the permitted restaurant screen directly. Print a saved payment voucher without another expense. | First implementation |
| Local browser access | One Windows host opens at sign-in by choice. A missing external drive should not trigger a folder wizard for routine work. | Requires Windows trial |
| Cashbook | One dated list of payments, refunds and expenses with hotel and restaurant filters. Separate cash, bank, UPI and card. Track internal transfers separately. | Date, method and department filters implemented. Internal transfers remain planned. |
| Invoice editor | Start without a reservation, duplicate drafts, enter nights and inclusive rates, apply advances, combine or separate food, retain terms and export a compact PDF. | Direct PDF, date-based nights, editable lines and stated advance implemented. Save, reopen and duplicate implemented. Food lines remain planned. |
| Final documents | Accountant verifies numbering, tax treatment, originals and correction process. Prove the trial case including retry and refund. | Issuance remains disabled |
| Closing | Count cash against opening plus cash receipts less cash refunds and payouts. Explain differences and export the register. | Existing close to simplify |

## Installation and recovery

Use the Windows package on one host with the original Windows account. The browser is the client. The default host address is http://127.0.0.1:3000/#dashboard on that computer while running. A phone needs the configured staff HTTPS address, network access and trust on that device. Keep the host awake. Never expose the ledger publicly or copy the database onto each client.

Use the tray command to close safely before upgrades. An existing ledger requires a fresh verified pair of encrypted database and owner files. Preserve the original data, WAL, credentials and backup keys on any failure. A same-PC copy cannot cover loss of the machine. Prove an independent restore before live use.

Before release, test clean setup, upgrade with existing records and disconnected external drive, locked key, busy port, reboot, sign-in, printer and restore on a spare PC. Compare guest counts, receipts, balances and owner login. Record the build and result here when verified. Update this record whenever a milestone or design decision changes.

## Direct proformas • 23 December 2026

From Today choose **Create proforma** or use **Proforma without booking** under Invoices. Enter the dates and guest name. Change line nights for a shorter stay within the group. Leave Bill to blank to use the guest name. Each download has its own PF reference and stays editable in the open dialog. Closing discards unsaved changes. Use **Save draft** to keep an editable local copy. Keep the downloaded PDF for your records.

A stated advance only changes the amount shown on this request. Record actual money once against the relevant booking. For a saved reservation document use the booking selector. The GH sequence and room calendar remain separate from direct requests.


### Resume work

Open **Invoices → Saved drafts**, choose the guest and date, then select **Open draft** to edit or **Duplicate** to create a separate copy. Duplication clears the advance. Update dates, prices and billing details before saving. If another staff member saved changes first, reopen the current version or save a new copy. Keep the issued PDF separately because the draft can change.

### Daily cashbook

Record expenses against Hotel, Restaurant or Shared. Check the selected department before saving. Earlier records remain Unassigned. Apply date, method and department together to review a till. Totals in the open cashbook reflect its filters. The Today summary remains hotel-wide for the current India business date. Drawer change excludes the opening float. Net movement includes digital transactions as well as cash.
