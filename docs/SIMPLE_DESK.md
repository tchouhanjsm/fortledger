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

Record expenses against Hotel, Restaurant or Shared. Check the selected department before saving. Earlier records remain Unassigned. Apply date, method and department together to review a till. Totals in the open cashbook reflect its filters. The Today summary remains hotel-wide for the current India business date determined by the hotel host, not a phone’s clock. A device-date mismatch is disclosed. The summary and open cashbook read the same transactional snapshot; Today shows its date, and the register shows the chosen date and filters. Visible desk data refreshes on focus and periodically. Untouched default dates roll at India midnight, while a deliberately selected date or unsaved/pending entry is retained with a warning to check the date before posting. Drawer change excludes the opening float. Net movement includes digital transactions as well as cash.

### Browser access and updates

Keep a single host running on the hotel network. Install the bundled runtime once on that computer, using the Windows account that owns the hotel data. Staff can bookmark the local site or use a home-screen shortcut. Update the host and refresh the browsers. Avoid running independent copies of the database. If the host shuts down, the other devices lose access until it starts again.

The default local address works on the host only. For a second device, first configure staff HTTPS on the host. In owner settings, use **Check staff phone address** and **Copy phone address**. Open the configured address on the hotel network after establishing device trust. Verify the login and the correct property on that device. Keep external backups independent of the host.

### Live preview and vendor payments

The proforma editor shows guest details and the amount due as you type. On a narrow screen, open **Live proforma preview** to review it. The downloaded PDF adds the configured payment details and property terms. Previewing does not save, issue or collect anything.

Under **Pay money**, start typing a previous payee or enter a new name. Select a match and open **Payment history** to see all recorded expense payments for that name across dates and departments. Reprint a voucher from its row. Two vendors with the same name share the same history, so use distinct names for them. The list comes from existing expenses and needs no separate registration.

### Expense response recovery

The browser keeps only the unresolved expense request ID for the signed-in operator on that browser origin, not the payee, note or amount. If a response is lost or the desk is reloaded, **Check pending expense** looks up that exact original request. If already recorded, it recovers its voucher without writing another transaction. If not found, staff may explicitly confirm the actual payment and retry using the same request ID; a delayed original request can never create a second row with that ID. After a confirmed save/recovery, a genuinely separate payment is allowed. Never clear browser data or switch devices/origins to retry an uncertain payment; review the original dated cashbook before entering another expense in that case. Private browser storage must be usable to record expenses.
### Financial safety: review before combined settlement

The folio presents the exact accommodation amount, unpaid food bill IDs and amounts, and the selected methods in the confirmation. The server checks the review token in the same write transaction after looking up an existing request marker. A new charge, changed allocation, or replaced bill requires refreshing and explicitly confirming again; the stale request writes nothing. An uncertain response can recover the original request in the open app even if the folio is now paid. This records staff-confirmed money received; it does not collect money.

### CEO release hold — critical review, 23 December 2026

**Do not release to hotel staff or use live records until demonstrated P0 financial and host-recovery failures are closed, then complete physical acceptance.** Passing earlier automated tests did not reproduce the concurrency and restart cases. Keep one host, one ledger, and five primary staff destinations; simplify before automating.

| Priority | Acceptance evidence required |
|---|---|
| P0 — combined settlement | The explicitly reviewed accommodation and food allocations must still match inside the write transaction. A new room charge or equal-total allocation change requires a new review, not a larger or differently allocated payment. Retry an already-saved request without another write. |
| P0 — uncertain expense/payment save | A response lost after posting followed by re-entry, including ₹950 versus ₹950.00, must recover the existing event or retain its retry identity. Legitimate second purchases after acknowledgement remain possible. No automatic posting. |
| P0 — outstanding queue | Paid accommodation with unpaid linked food remains in Receive Money, including checked-out guests; show combined and food due, preserve separate payment records and settle through the guest folio. |
| P0 — date and freshness | India business-day rollover refreshes untouched defaults without rewriting intentional historic dates. Two active browsers must be able to refresh the same authoritative collections and cashbook values. |
| P0 — Windows and recovery | Interrupted fresh setup must be safely retryable, never overwrite pre-existing credentials or data; independent restored encrypted pair must prove owner login, original records and startup. |
| P1 — staff UI and automation | Premium compact responsive design, fewer duplicate actions, full-due suggestion and original receipt printing, prior counted-cash suggestion with explicit staff confirmation, truthful live amounts and protected editable drafts. |
| P2 — extras | Paired internal transfers and monthly summaries only after critical integrity/recovery gates. No new platform, kitchen tickets, or mandatory subscriptions. |

A reviewed screenshot is not deployment evidence. Do not enable statutory GST issuance, unverified automatic collection, or production release just because the CI suite is green.


### Accommodation payment response recovery

A direct accommodation payment retains its opaque request ID for the signed-in operator and booking on this browser origin. **Check pending payment** reads the original receipt via its booking, request ID and the actor recorded in the immutable payment audit. It never posts a payment on load. A recovered receipt shows its original amount and method and clears the form; a new actual payment requires a separate explicit confirmation. If the request was not found, review the real funds, then retry using the same reference. A delayed original write and changed retry cannot create two payments from one reference. Do not clear storage, switch devices or switch bookings to retry an uncertain receipt; review the original booking's payment ledger first.

Recovering a previous expense or accommodation payment does not save the current form. Equivalent values (including decimal formatting such as 950 versus 950.00) are cleared after recovery. A distinct draft remains visible for review and a separate explicit submission; this prevents both duplicate retries and lost new work.

Direct accommodation receipts now require the currently reviewed accommodation due, net paid and adjusted total to match inside the same server transaction. A combined settlement or other receipt/adjustment arriving first rejects the stale review without another payment. If actual excess funds arrived, the operator explicitly confirms the amount above the current due; the review and confirmation are audited. The browser requires current secure-context Web Locks for new payment/expense submissions to serialize same-origin tabs; unsupported browsers can still check saved references read-only and should use a current browser at the hotel’s secure address.


### Collecting a stay with restaurant charges

Check **Total due** against the room and food lines. Use **+ Room payment** for a room-only receipt, including a partial payment. Food stays outstanding. Use **Review / settle folio** in Receive money or **Guest folio** in Bookings to collect both. If only food remains, open the folio. Recover an unconfirmed payment before collecting again.

### Reception workflow review · 24 December 2026

- Select **In-house rooms**, **Arrivals pending**, **Departures pending** or **Outstanding** on Today to open the matching guest list. The first figure counts rooms, so one group booking can represent several rooms.
- **Receive money → Recover settlement → Check original settlement** looks up an interrupted combined payment without posting one. Return with the same operator, browser profile and hotel address. Only the pending reference is retained locally. Check the ledger and actual funds before retrying. A different device, cleared browser storage or a missing receipt requires manual reconciliation. A zero balance alone cannot identify who received payment. A stale settlement review keeps its pending reference; review the new split before retrying, not a new payment identity. Do not post a separate food payment while the combined reference is unresolved.
- **Save draft** keeps a direct proforma editable. Closing a changed proforma asks before discarding edits. Downloading a PDF does not save a draft. A browser reload or device shutdown can still lose unsaved edits.
- The preview and PDF use the same exact paise calculation and validation. Check the dates, room count and stated advance when the preview flags a problem. A shorter stay on an individual line is allowed. Automatic night counts leave manually adjusted lines alone.
- Before recording an expense, the desk verifies the hotel business date again. Confirm deliberately selected historical dates; a host day rollover during submission requires another review.
- At closing, enter opening cash and the physical count. FortLedger calculates the difference. Check the date and reconcile discrepancies before confirming. If payment totals change during sign-off, review the refreshed totals and count again. Refresh older browser tabs before the first close after updating.

### Decisions from the team review

| Workflow | Automation adopted | Decision left to staff |
| --- | --- | --- |
| Reception | Open the matching work queue from the summary | Confirm arrival or departure |
| Interrupted payment | Locate the original receipt by its reference | Check the money and approve a retry |
| Invoicing | Check quantities and protect unsaved edits | Set rates, choose group lines, save or discard |
| Closing | Compare payment totals again during the write | Count cash and acknowledge differences |

Keep automatic restart recovery separate from these changes. Test a failed startup on a disposable Windows host before enabling unattended updates. Preserve the previous program files, the ledger and original credentials. Continue to use the release checks in [device acceptance](PHASE8_RELEASE_GATES.md).

### Cashier checks · 25 December 2026

- Read the room and booking number next to the checked-in guest. Two guests may have the same name. Select manual entry only when you intend to leave a charge for later matching.
- Review the total, method and recipient together. After a successful save or clearing the draft, select the next payment method and guest again. The last room and table are cleared.
- If a save loses its confirmation, check **Saved bills** before doing anything else. After reopening the same hotel address with the same cashier and browser profile, use **Check previous bill**. A matching receipt opens without a new sale. If there is no match, verify the ledger and the actual transaction, then re-enter the original bill and retry using its retained reference. Never repeat a sale on another device to test whether it went through.
- Only a random pending reference is retained in the browser. Unsaved cart contents are not restored. Clearing browser storage removes the reference. The cashier needs a current browser with storage and Web Locks on localhost or staff HTTPS.
- Repeated clicks during one print request in the same page share a single send. A successful network send cannot confirm paper output. Inspect the printer and saved print status before approving any reprint.

### Returning guests and repeated payouts · 25 December 2026

**Find a guest.** Search by name, phone or company in Guests. The directory displays up to 50 matches at a time. Refine the search for common names. In a large directory the booking editor includes the same search. Selecting a profile fills the guest and company. Opening or refreshing an existing reservation keeps its linked guest and selected rooms, including profiles outside the first 50. No records are merged by name.

**Reuse billing details.** In a direct proforma type at least two characters in Guest / group name. Choose a matching profile to use its name and fill an empty payer field. Entering a matching Bill to name can show up to three addresses from prior issued proformas. Verify the source number and address before selecting one. Changing the payer clears an unedited suggested address. Manually entered details take priority. Room descriptions use active room categories and available meal plans. No past rate, dates, payment or invoice number are copied.

**Check vendor payments.** A named payee, the same amount and the same business date trigger a warning with the earlier voucher number, even if the payment method or department changed. Cancel to check the cashbook and keep the form. Confirm only for a genuinely separate payout. The server checks the latest matching voucher again during the write. An exact retry of a previously saved request still returns its original voucher. Blank payees and different spellings can miss a match.
