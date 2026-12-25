const METHODS=['cash','upi','card','bank','unrecorded'];
const LOCAL_DATE="date(datetime(created_at,'+5 hours','+30 minutes'))";

function validateDay(value){
  if(typeof value!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)||
     !Number.isFinite(Date.parse(value+'T00:00:00Z'))||
     new Date(value+'T00:00:00Z').toISOString().slice(0,10)!==value)
    throw new Error('Use a valid YYYY-MM-DD business date');
  return value;
}
function sourceAmounts(db,sql,date){
  return db.prepare(sql).all(date);
}
export function dailyCollections(db,date){
  date=validateDay(date);
  const sources={
    hotel_payments:sourceAmounts(db,`
      SELECT method,SUM(amount_paise) amount_paise,COUNT(*) count
      FROM payments WHERE ${LOCAL_DATE}=? GROUP BY method`,date),
    restaurant_direct:sourceAmounts(db,`
      SELECT payment_method method,SUM(total_paise) amount_paise,COUNT(*) count
      FROM restaurant_bills WHERE payment_method!='room' AND ${LOCAL_DATE}=?
      GROUP BY payment_method`,date),
    restaurant_settlements:sourceAmounts(db,`
      SELECT method,SUM(b.total_paise) amount_paise,COUNT(*) count
      FROM restaurant_settlements s JOIN restaurant_bills b ON b.id=s.restaurant_bill_id
      WHERE date(datetime(s.created_at,'+5 hours','+30 minutes'))=? GROUP BY method`,date),
    recorded_refunds:sourceAmounts(db,`
      SELECT method,SUM(amount_paise) amount_paise,COUNT(*) count
      FROM payment_refunds WHERE ${LOCAL_DATE}=? GROUP BY method`,date)
  };
  const expenseRows=db.prepare(`SELECT method,SUM(amount_paise) amount_paise,COUNT(*) count
    FROM expenses WHERE business_date=? GROUP BY method`).all(date);
  const by_method={};
  for(const method of METHODS)by_method[method]={
    hotel_paise:0,restaurant_paise:0,refund_paise:0,expense_paise:0,net_collected_paise:0,unverified_receipts:method==='unrecorded'
  };
  const knownSources=['hotel_payments','restaurant_direct','restaurant_settlements','recorded_refunds'];
  for(const source of knownSources){
    for(const row of sources[source]){
      if(!(row.method in by_method))throw new Error('Unknown ledger method requires review');
      const method=by_method[row.method];
      if(source==='hotel_payments')method.hotel_paise+=row.amount_paise;
      if(source==='restaurant_direct'||source==='restaurant_settlements')method.restaurant_paise+=row.amount_paise;
      if(source==='recorded_refunds')method.refund_paise+=row.amount_paise;
    }
  }
  for(const row of expenseRows){
    if(!(row.method in by_method))throw new Error('Unknown expense method needs review');
    by_method[row.method].expense_paise+=row.amount_paise;
  }
  for(const totals of Object.values(by_method))
    totals.net_collected_paise=totals.hotel_paise+totals.restaurant_paise-totals.refund_paise;
  const sum=key=>Object.values(by_method).reduce((total,m)=>total+m[key],0);
  const restaurant_bills_created_count=db.prepare(`SELECT COUNT(*) n FROM restaurant_bills WHERE ${LOCAL_DATE}=?`).get(date).n;
  const unmatched=db.prepare(`SELECT COUNT(*) AS count,COALESCE(SUM(total_paise),0) AS amount_paise
    FROM restaurant_bills WHERE payment_method='room' AND booking_id IS NULL`).get();
  const unpaid=db.prepare(`SELECT COUNT(*) AS count,COALESCE(SUM(b.total_paise),0) AS amount_paise
    FROM restaurant_bills b LEFT JOIN restaurant_settlements s ON s.restaurant_bill_id=b.id
    WHERE b.payment_method='room' AND s.id IS NULL`).get();
  return {
    business_date:date,timezone:'Asia/Kolkata',
    by_method,
    hotel_received_paise:sum('hotel_paise'),
    restaurant_received_paise:sum('restaurant_paise'),
    restaurant_bills_created_count,
    refunds_recorded_paise:sum('refund_paise'),
    net_collections_paise:sum('net_collected_paise'),
    expenses_paid_paise:sum('expense_paise'),
    net_cash_movement_paise:sum('net_collected_paise')-sum('expense_paise'),
    unrecorded_method_paise:by_method.unrecorded.hotel_paise,
    current_unmatched_room_charges:unmatched,
    current_unpaid_room_charges:unpaid,
    notes:[
      'Cash/UPI/card/bank values are operator-recorded, not bank verified',
      'Refund events are recorded locally; actual transfer must be separately verified',
      'Unsettled room charges do not count as money collected',
      'Expenses are staff-recorded outflows by chosen business date, not GST deductible amounts',
      'Net cash movement is collections minus recorded expenses, NOT profit or earned revenue'
    ]
  };
}

// Read the original financial events. A room bill enters this register only
// on settlement. Expenses follow the selected business date even if backdated.
export function dailyCashbook(db,date){
  validateDay(date);
  return db.prepare(`
    SELECT p.created_at AS recorded_at, 'Hotel payment' AS kind, p.id AS source_id,
      b.guest_name AS party, p.method, p.amount_paise AS signed_paise, 'hotel' AS department
    FROM payments p JOIN bookings b ON b.id=p.booking_id
    WHERE date(p.created_at,'+330 minutes')=@date
    UNION ALL
    SELECT r.created_at,'Hotel refund',r.id,b.guest_name,r.method,-r.amount_paise,'hotel'
    FROM payment_refunds r JOIN bookings b ON b.id=r.booking_id
    WHERE date(r.created_at,'+330 minutes')=@date
    UNION ALL
    SELECT created_at,'Restaurant bill',id,'',payment_method,total_paise,'restaurant'
    FROM restaurant_bills WHERE payment_method!='room' AND date(created_at,'+330 minutes')=@date
    UNION ALL
    SELECT s.created_at,'Restaurant settlement',b.id,COALESCE(g.guest_name,b.manual_guest),
      s.method,b.total_paise,'restaurant'
    FROM restaurant_settlements s JOIN restaurant_bills b ON b.id=s.restaurant_bill_id
    LEFT JOIN bookings g ON g.id=b.booking_id WHERE date(s.created_at,'+330 minutes')=@date
    UNION ALL
    SELECT created_at,'Expense',id,COALESCE(NULLIF(payee,''),category),method,-amount_paise,department
    FROM expenses WHERE business_date=@date
    ORDER BY recorded_at DESC,kind,source_id DESC
  `).all({date});
}
