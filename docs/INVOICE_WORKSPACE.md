# FortLedger invoice workspace — proforma and review-only GST draft

**From Invoices, no navigation to Bookings is required.**

1. Choose a non-cancelled reservation in **Choose an existing reservation** and click **+ Create proforma**. Review the recipient and editable accommodation lines in the same workspace, then save. Existing immutable proformas open directly as PDFs; a booking is not charged again.
2. If no booking exists, click **+ New guest & proforma** in Invoices. Complete the same regular reservation form; after saving, the proforma editor opens automatically. This preserves the seven-room availability checks, booking/payment idempotency and financial audit trail. **It does create a real booking record**, so avoid inventing room inventory to make an invoice.
3. Click **Tax draft** beside an existing proforma to prepare the **GST review draft** with recipient fields and SAC classifications. It is watermarked **NOT A LEGAL TAX INVOICE** and is not statutory issuance. Only a licensed accountant and hotel owner can authorize any future final tax-invoice workflow.
4. Download either PDF from the Invoices list. One or a few accommodation rows and the existing terms fit on **one A4 page** in the redesigned layouts. Exceptionally long custom line lists may require continuation pages rather than hiding or clipping money/terms.
5. Invoice snapshots and their numbering are immutable once created. There is no delete/reissue of payment, tax, or proforma history under the owner deletion controls.

## Mac developer workflow

Run FortLedger using the same existing data-directory environment variable and backup arrangement you already use on macOS. Before changing code, stop the app and verify a consistent SQLite snapshot and administrator credential backup. Update via fast-forward only on a clean `main` checkout, install dependencies and run `npm test`, then restart using your existing command. Do **not** run Windows PowerShell setup scripts or start with a different data directory.

## Limits

Standalone proforma drafts remain editable and download with separate PF references without reserving inventory or recording an advance; immutable booking-linked GH proformas belong to a validated reservation and preserve its folio/guest trail. Final statutory GST tax invoices remain gated until external compliance review. The 5% tax breakdown in proforma snapshots is illustrative, not a tax determination.


### Reviewed booking-linked issue and original recovery
A booking-linked proforma can be issued only against the booked stay and recorded advance actually reviewed by the operator. Another staff member's payment or booking edit requires refreshing and reviewing again; no proforma or invoice number is created by a stale request. If issue response or lookup is interrupted, use **Check original / refresh booking review**. When an original exists, the editor displays its actual saved recipient, guest, dates, lines, amounts and terms, with an explicit **View original PDF** action. Later unsaved recipient or line edits are retained separately and cannot replace the original; closing the edited form requires discard confirmation. Reloading and opening a saved booking's proforma displays the original. There is still only one immutable linked proforma, no payment created by issue/recovery, and no statutory tax issuance.

Release acceptance: synthetic two-staff advance/date/contract change, concurrent issue, dropped committed response and lookup, explicit original recovery and re-open, preserved snapshot/number/ledger, and original PDF content comparison through temporary paths. Physical Windows/print acceptance and accountant signoff remain separate.


### Interrupted editable direct draft save
A new draft save retains only an opaque reference in the current operator's browser. If a response is lost, reopen the direct proforma editor and check the earlier draft. The saved draft can be opened explicitly, or acknowledged while keeping distinct unsaved entries separate. If no draft is found, review the original entries and explicitly retry with the same reference. Draft creation stores a minimal actor/request/draft/fingerprint marker in the existing v13 ledger; existing draft versions and explicit duplication remain unchanged. A new draft, lookup, or recovery never creates a reservation, payment or invoice number. Old v13 drafts remain readable and editable; backups include the marker, with no schema-version bump. The marker initialization and integrity check run in the protected v13 database startup transaction; this schema addition is a protected code-only update. Verify independent encrypted ledger and matching original owner-credential recovery before applying it. A routine same-PC-only checkpoint is insufficient; a native installer is not required merely for this additive schema. Native staff-device acceptance remains separate.
