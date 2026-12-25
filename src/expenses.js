import {toPaise} from './finance.js';
import {recordAudit} from './financial-audit.js';

export const EXPENSE_CATEGORIES=['supplies','housekeeping','maintenance','utilities','transport','staff','other'];
const METHODS=['cash','upi','card','bank'];
export function ensureExpenseSchema(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS expenses(
      id INTEGER PRIMARY KEY,
      business_date TEXT NOT NULL,
      category TEXT NOT NULL CHECK(category IN('supplies','housekeeping','maintenance','utilities','transport','staff','other')),
      amount_paise INTEGER NOT NULL CHECK(amount_paise>0),
      method TEXT NOT NULL CHECK(method IN('cash','upi','card','bank')),
      payee TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      request_id TEXT NOT NULL UNIQUE,
      actor_id INTEGER,
      actor_username TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_expenses_business_date ON expenses(business_date,id);
  `);
}
// Also runs on existing v13 ledgers. The default preserves the distinction
// between a shared expense and a legacy entry whose department is unknown.
export function ensureExpenseDepartmentSchema(db){
  if(!db.pragma('table_info(expenses)').some(column=>column.name==='department')){
    db.exec(`ALTER TABLE expenses ADD COLUMN department TEXT NOT NULL DEFAULT 'unassigned'
      CHECK(department IN ('hotel','restaurant','shared','unassigned'))`);
  }
}
export function expenseDate(value){
  if(typeof value!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)||
    !Number.isFinite(Date.parse(value+'T00:00:00Z'))||
    new Date(value+'T00:00:00Z').toISOString().slice(0,10)!==value)
    throw new Error('Use a valid YYYY-MM-DD expense date');
  return value;
}
export function recordExpense(db,input,actor,{hostDate,requireDateReview=false,checkVendor=false}={}){
  if(!actor||!input||typeof input!=='object'||Array.isArray(input))throw new Error('Invalid expense details');
  const business_date=expenseDate(input.business_date);
  const category=input.category,method=input.method;
  const {department='unassigned'}=input;
  if(!['hotel','restaurant','shared','unassigned'].includes(department))
    throw new Error('Choose a valid expense department');
  if(!EXPENSE_CATEGORIES.includes(category))throw new Error('Choose an expense category');
  if(!METHODS.includes(method))throw new Error('Choose cash, UPI, card or bank');
  const amount_paise=toPaise(input.amount);
  if(amount_paise<=0)throw new Error('Expense must exceed zero');
  const payee=typeof input.payee==='string'?input.payee.trim():'',
    note=typeof input.note==='string'?input.note.trim():'';
  if(payee.length>120||note.length>300)throw new Error('Expense payee or note too long');
  const request_id=input.request_id;
  if(typeof request_id!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(request_id))
    throw new Error('Unique expense request ID required');
  return db.transaction(()=>{
    const existing=db.prepare('SELECT * FROM expenses WHERE request_id=?').get(request_id);
    if(existing){
      if((existing.actor_id===null?existing.actor_username!==actor.username:existing.actor_id!==actor.id)||existing.business_date!==business_date||existing.category!==category||
        existing.amount_paise!==amount_paise||existing.method!==method||
        existing.payee!==payee||existing.note!==note||existing.department!==department)
        throw new Error('Expense request ID already used with different details');
      return {...existing,already_recorded:true};
    }
    // Old tabs cannot silently post a stale automatic date after host midnight.
    // Committed request replay above remains independent of the current day.
    if(requireDateReview||input.reviewed_host_date!==undefined){
      const today=expenseDate(hostDate());
      if(input.reviewed_host_date!==today){
        const error=new Error('Hotel business date changed or was not reviewed. Refresh and review the expense date; nothing was recorded.');
        error.code='STALE_EXPENSE_DATE';throw error;
      }
      if(business_date!==today&&input.acknowledge_other_date!==true)
        throw new Error('Confirm the selected expense date differs from the current hotel business date.');
    }
    // A fresh request from a second desk can represent the same real payout.
    // Acknowledge the latest voucher only. The original request still replays above.
    let previous;
    if(checkVendor&&payee){
      previous=db.prepare(`SELECT id,method,department FROM expenses
        WHERE business_date=? AND amount_paise=? AND payee=? COLLATE NOCASE
        ORDER BY id DESC LIMIT 1`).get(business_date,amount_paise,payee);
      if(previous&&input.reviewed_voucher_id!==previous.id)
        throw Object.assign(new Error('A matching vendor payment already exists.'),{
          code:'REVIEW_VENDOR_PAYMENT',voucher:previous
        });
    }
    const inserted=db.prepare(`INSERT INTO expenses
      (business_date,category,amount_paise,method,payee,note,request_id,actor_id,actor_username,department)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(business_date,category,amount_paise,method,payee,note,
      request_id,actor.id,actor.username,department);
    const id=Number(inserted.lastInsertRowid);
    recordAudit(db,actor,'expense.recorded','expense',id,{business_date,category,amount_paise,method,department,
      ...(previous?{reviewed_voucher_id:previous.id}:{})});
    return {...db.prepare('SELECT * FROM expenses WHERE id=?').get(id),already_recorded:false};
  }).immediate();
}
export function listExpenses(db,date){
  date=expenseDate(date);
  return db.prepare(`SELECT id,business_date,category,department,amount_paise,method,payee,note,
    actor_username,created_at FROM expenses WHERE business_date=? ORDER BY id DESC`).all(date);
}

// Derive suggestions from paid expenses. A new payee never requires registration.
export function vendorNames(db){
  return db.prepare(`SELECT payee FROM expenses WHERE payee<>''
    GROUP BY payee COLLATE NOCASE ORDER BY max(id) DESC`).pluck().all();
}
export function vendorHistory(db,payee){
  if(typeof payee!=='string'||!payee.trim()||payee.length>120)throw new Error('Choose a payee');
  return db.prepare(`SELECT id,business_date,category,department,amount_paise,method,payee,
    note,actor_username FROM expenses WHERE payee=? COLLATE NOCASE
    ORDER BY business_date DESC,id DESC`).all(payee.trim());
}

// A request identity is private to the operator who submitted it.
export function findExpenseRequest(db,requestId,actor){
  if(typeof requestId!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(requestId)||!actor)
    throw new Error('Invalid expense request ID');
  return db.prepare('SELECT * FROM expenses WHERE request_id=? AND (actor_id=? OR (actor_id IS NULL AND actor_username=?))').get(requestId,actor.id,actor.username)||null;
}
