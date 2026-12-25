import {normalizeInvoiceInput,normalizeDirectInvoiceInput} from './invoice-validation.js';
import {occupiedRoomCount,monthGrid} from './calendar-utils.js';
import {VIEWS,viewForHash} from './navigation.js';
import {createWorkspaceNavigator} from './workspace-navigation.js';
import {createConfirmAction} from './ui-dialog.js';
import {matchesWorkQueue,bookingNextActionCue,outstandingFolio} from './booking-work-queue.js';
import {BOOKING_CARD_BATCH,bookingCardPage} from './booking-card-page.js';
import {bookingDraftError} from './booking-editor-guards.js';
import {todayAttention} from './today-attention.js';
import {prepareDailyClosing} from './daily-close-preparation.js';
import {shiftHandover} from './shift-handover.js';
import {stayMetrics} from './stay-metrics.js';
import {createOwnerUpdateNotice} from './update-notice.js';
import {chooseWindowsUpdateAction} from './windows-update-choice.js';
import {reconcileRestaurantSaveFailure} from './restaurant-save-recovery.js';
import {compareCheckoutBalances} from './checkout-balance-comparison.js';
const $ = selector => document.querySelector(selector);
const confirmAction=createConfirmAction($('#shizuka-confirm-dialog'));
$('#skip-to-main').onclick=()=>{
  const main=$('#workspace-main');
  main.focus({preventScroll:true});
  main.scrollIntoView({block:'start'});
};

function setupSidebarToggle(){
  const sidebar=document.querySelector('.sidebar'),button=$('#sidebar-toggle');
  if(!sidebar||!button)return;
  let collapsed=false;
  try{collapsed=localStorage.getItem('fortledger.sidebar.compact')==='1';}catch{}
  function update(){
    sidebar.classList.toggle('is-collapsed',collapsed);
    button.setAttribute('aria-expanded',String(!collapsed));
    const action=collapsed?'Expand sidebar':'Minimise sidebar';
    button.setAttribute('aria-label',action);
    button.title=action;
    button.querySelector('span').textContent=collapsed?'›':'‹';
    for(const anchor of sidebar.querySelectorAll('nav a')){
      const name=anchor.querySelector('.nav-label')?.textContent?.trim();
      if(name)anchor.title=collapsed?name:'';
    }
  }
  button.onclick=()=>{
    collapsed=!collapsed;update();
    try{localStorage.setItem('fortledger.sidebar.compact',collapsed?'1':'0');}catch{}
  };
  update();
}
setupSidebarToggle();
let currentUser=null;
const updateNotice=createOwnerUpdateNotice({
  check:()=>api('/api/system/updates'),
  show:()=>{
    $('#owner-update-notice').hidden=false;
    $('#owner-update-notice').title='A newer FortLedger build is available; review before installing';
  },
  hide:()=>{$('#owner-update-notice').hidden=true;}
});
const isLocalUpdateHost=()=>['127.0.0.1','localhost'].includes(window.location.hostname);
function refreshOwnerUpdateNotice(){
  // Never let network checks slow or interrupt a booking, invoice or payment.
  // Read-only owner notice; code update requires explicit readiness and approval.
  void updateNotice.refresh({
    owner:currentUser?.role==='owner'&&can('system.update'),
    local:isLocalUpdateHost()
  });
}
$('#owner-update-notice').onclick=()=>{
  if(currentUser?.role!=='owner'||!can('system.update'))return;
  window.location.hash='profile';
  $('#update-center-check').click();
};
const can=permission=>Boolean(currentUser&&(currentUser.permissions.includes('*')||currentUser.permissions.includes(permission)));
const VIEW_ACCESS={dashboard:'profile.read',bookings:'bookings.read',rooms:'rooms.read',guests:'guests.read',invoices:'invoices.read',restaurant:'restaurant.pos','restaurant-admin':'menu.manage','business-settings':'settings.read',profile:'profile.read'};
const isRestaurantCashier=()=>currentUser?.role==='cashier'||currentUser?.unsecured_fixture===true;
function canVisitView(view){
  if(!currentUser)return true;
  if(view==='restaurant')return isRestaurantCashier();
  if(view==='restaurant-admin')return currentUser.role==='owner'||
    currentUser.role==='manager'||currentUser.unsecured_fixture===true;
  if(view==='dashboard'&&currentUser.role==='cashier')return false;
  return can(VIEW_ACCESS[view]);
}
const workspaceNavigator=createWorkspaceNavigator({win:window,doc:document,
  render:applyWorkspaceView,views:VIEWS,canVisit:canVisitView});
function routeRestaurantNavigation(){
  const admin=currentUser&&['owner','manager'].includes(currentUser.role)&&!currentUser.unsecured_fixture;
  const dest=admin?'restaurant-admin':'restaurant';
  const links=[...document.querySelectorAll('.sidebar nav a[href^="#restaurant"], #mobile-shortcuts a[data-view^="restaurant"]')];
  for(const link of links){
    link.setAttribute('href','#'+dest);
    if(link.dataset.view)link.dataset.view=dest;
    const name=link.querySelector('.nav-label');
    if(name)name.textContent=admin?'Restaurant management':'Restaurant';
    else link.textContent=admin?'Restaurant admin':'Restaurant';
  }
}
function applyWorkspaceView(){
  routeRestaurantNavigation();
  let view=viewForHash(window.location.hash);
  if(currentUser&&!canVisitView(view))
    view=can('bookings.read')?'bookings':canVisitView('restaurant')?'restaurant':
      canVisitView('restaurant-admin')?'restaurant-admin':'profile';
  const history=$('#restaurant-history-section');
  const admin=['owner','manager'].includes(currentUser?.role)&&!currentUser?.unsecured_fixture;
  const host=admin?$('#restaurant-admin-history-slot'):$('#restaurant');
  if(history.parentElement!==host)host.append(history);
  const config=VIEWS[view],shown=new Set(config.sections);
  // Only the no-auth disposable test fixture shows both areas together.
  if(currentUser?.unsecured_fixture&&view==='restaurant')shown.add('restaurant-admin');
  for(const id of ['dashboard','stats','calendar','bookings','guests','rooms','invoices','restaurant','restaurant-admin','business-settings','roadmap','profile']){
    const panel=document.getElementById(id);
    // A direct restaurant bookmark must not flash the history before the cashier role loads.
    if(panel)panel.hidden=!shown.has(id)||(!currentUser&&id==='restaurant');
  }
  renderRestaurantWorkspaceTab();
  $('#workspace-title').textContent=config.title;
  $('#workspace-subtitle').textContent=config.subtitle;
  $('#new-booking').hidden=view!=='bookings'||!can('bookings.write');
  for(const nav of document.querySelectorAll('.sidebar nav a')){
    nav.hidden=Boolean(currentUser&&!canVisitView(viewForHash(nav.getAttribute('href'))));
    const active=viewForHash(nav.getAttribute('href'))===view;
    nav.classList.toggle('active',active);
    if(active)nav.setAttribute('aria-current','page');
    else nav.removeAttribute('aria-current');
  }
  updateMobileNavigation(view);
  window.scrollTo(0,0);
  workspaceNavigator.afterRender(view);
}
function updateMobileNavigation(view){
  const quick=$('#mobile-shortcuts'),more=$('#mobile-more-panel'),toggle=$('#mobile-more-toggle');
  if(!quick||!more||!toggle)return;
  for(const anchor of document.querySelectorAll('#mobile-shortcuts a, #mobile-more-panel a')){
    const target=anchor.dataset.view;
    anchor.hidden=Boolean(!currentUser||!canVisitView(target));
    const selected=view===target;
    anchor.classList.toggle('active',selected);
    if(selected)anchor.setAttribute('aria-current','page');
    else anchor.removeAttribute('aria-current');
  }
  const extras=[...more.querySelectorAll('a')];
  toggle.hidden=!extras.some(a=>!a.hidden);
  more.hidden=true;toggle.setAttribute('aria-expanded','false');
  quick.hidden=!currentUser;
}
$('#mobile-more-toggle').onclick=()=>{
  const panel=$('#mobile-more-panel'),toggle=$('#mobile-more-toggle');
  panel.hidden=!panel.hidden;
  toggle.setAttribute('aria-expanded',String(!panel.hidden));
};
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape')return;
  const panel=$('#mobile-more-panel'),toggle=$('#mobile-more-toggle');
  if(panel.hidden)return;
  event.preventDefault();
  panel.hidden=true;
  toggle.setAttribute('aria-expanded','false');
  toggle.focus({preventScroll:true});
});
window.addEventListener('hashchange',applyWorkspaceView);

const money = paise => new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format(paise/100);
const label = (tag,text,klass) => {const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(klass)e.className=klass;return e;};
const dateISO = d => d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
const addDays = (d,days) => { const x=new Date(d.getFullYear(),d.getMonth(),d.getDate()+days);return x; };
const fmtDay = iso => new Date(iso+'T12:00:00').toLocaleDateString('en-IN',{day:'numeric',month:'short'});
const statusOptions=['reserved','checked_in','checked_out','cancelled'];
let rooms=[],bookings=[],invoices=[],businessSettings=null,menu=[],restaurantTables=[],restaurantBills=[],maintenanceIssues=[],guests=[],backupStatus=null,closeAttention=[],cart=[],editingId=null,weekStart=new Date(),calendarMode='week';
weekStart=addDays(weekStart,-((weekStart.getDay()+6)%7));
let connectionState='checking';
function setConnectionStatus(state){
  connectionState=state;
  const el=$('#connection-status');
  if(!el)return;
  el.dataset.state=state;
  el.textContent=state==='connected'?'FortLedger server reachable':
    state==='login'?'FortLedger server reachable — sign-in required':
    state==='lost'?'Connection lost — check the ledger before retrying a booking or bill':
    'Checking local server…';
}
let serverProbePending=false;
async function probeServerConnection(){
  if(serverProbePending)return;
  if(navigator.onLine===false){setConnectionStatus('lost');return;}
  serverProbePending=true;
  try{
    const response=await fetch('/api/auth/status',{method:'GET',cache:'no-store',credentials:'same-origin'});
    if(!response.ok)throw new Error('Local status endpoint unavailable');
    const state=await response.json();
    setConnectionStatus(state.authenticated===false?'login':'connected');
  }catch{setConnectionStatus('lost');}
  finally{serverProbePending=false;}
}
async function api(url,options={}){
  let response;
  try{response=await fetch(url,{headers:{'Content-Type':'application/json'},...options});}
  catch(error){setConnectionStatus('lost');throw error;}
  setConnectionStatus('connected');
  const data=await response.json();
  if(response.status===401&&url!=='/api/auth/status'){window.location.href='/login.html';throw new Error('Login required');}
  if(!response.ok){
    const error=new Error(data.error||'Request failed');error.httpStatus=response.status;error.code=data.code;
    if(data.code==='REVIEW_VENDOR_PAYMENT')error.voucher=data.voucher;
    throw error;
  }
  return data;
}
function setMessage(message){const node=$('#form-error');node.textContent=message;}
let bookingCardVisibleCount=BOOKING_CARD_BATCH,lastBookingFilterKey='';
function renderBookings(){
  const q=$('#search').value.trim().toLowerCase(),list=$('#booking-list');list.replaceChildren();
  const statusFilter=$('#booking-status-filter')?.value||'all';
  const workFilter=$('#booking-work-filter')?.value||'all';
  for(const button of document.querySelectorAll('[data-booking-queue]')){
    button.setAttribute('aria-pressed',String(button.dataset.bookingQueue===workFilter));
  }
  const today=hotelToday();
  const filterKey=JSON.stringify([q,statusFilter,workFilter]);
  if(filterKey!==lastBookingFilterKey){
    bookingCardVisibleCount=BOOKING_CARD_BATCH;
    lastBookingFilterKey=filterKey;
  }
  const filtered=bookings.filter(b=>
    (statusFilter==='all'||b.status===statusFilter)&&
    (matchesWorkQueue(b,workFilter,today)||(workFilter==='outstanding'&&can('payments.write')&&(hasPendingPayment(b.id)||pendingCombinedId(b.id))))&&
    [String(b.id),b.guest_name,b.company_name,b.category,b.assigned_room||'']
      .some(v=>String(v||'').toLowerCase().includes(q)));
  const page=bookingCardPage(filtered,bookingCardVisibleCount);
  const count=$('#booking-results-count');
  count.textContent=page.shown+' of '+filtered.length+' matching bookings shown'+
    (filtered.length!==bookings.length?' · '+bookings.length+' saved total':'')+
    (workFilter!=='all'?' · hotel date '+today:'');
  const loadMore=$('#booking-list-more');
  loadMore.hidden=!page.hasMore;
  loadMore.textContent='Show '+Math.min(BOOKING_CARD_BATCH,page.remaining)+
    ' more bookings ('+page.remaining+' remaining)';
  if(!filtered.length)list.append(label('p',
    bookings.length?'No bookings match these filters. Clear filters to view the ledger.':
      'No bookings yet. Create your first reservation.','muted'));
  for(const b of page.items){
    const row=label('div',undefined,'booking-row');
    const guest=label('div');guest.append(label('strong',b.guest_name),label('small',[b.company_name,b.category,b.assigned_room].filter(Boolean).join(' · ')));
    if(b.pickup_notes||b.stay_notes){
      const noteHint=label('small',(b.pickup_notes?'Pickup noted':'')+
        (b.pickup_notes&&b.stay_notes?' · ':'')+(b.stay_notes?'Stay notes':''),
        'booking-note-indicator');
      guest.append(noteHint);
    }
    const dates=label('div');dates.append(label('strong',fmtDay(b.checkin)+' → '+fmtDay(b.checkout)),label('small',b.rooms_count+' room(s) · '+b.nights+' night(s) · '+b.meal_plan));
    const stage=label('div');const status=label('select');status.setAttribute('aria-label','Booking status for '+b.guest_name);
    const possible={reserved:['reserved','checked_in','cancelled'],checked_in:['checked_in','checked_out'],
      checked_out:['checked_out'],cancelled:['cancelled']};
    for(const state of possible[b.status]||[b.status]){
      const opt=label('option',state.replaceAll('_',' '));opt.value=state;status.append(opt);
    }
    status.value=b.status;status.disabled=!can('bookings.write')||['cancelled','checked_out'].includes(b.status);
    status.onchange=async()=>{
      const next=status.value;
      const body={status:next};
      if(next==='checked_in'&&(b.room_ids||[]).length!==b.rooms_count){
        alert('Assign every booked physical room before checking in.');status.value=b.status;return;
      }
      if(next==='checked_in'&&!confirm(
        'Confirm the guest has physically arrived and the assigned room is ready for check-in?')){
        status.value=b.status;return;
      }
      const day=hotelToday();
      const offDateCheckin=next==='checked_in'&&(day<b.checkin||day>=b.checkout);
      const earlyCheckout=next==='checked_out'&&day<b.checkout;
      if(offDateCheckin||earlyCheckout){
        if(!['owner','manager'].includes(currentUser?.role)){
          alert('Only an owner or manager can approve a check-in outside stay dates or an early checkout.');
          status.value=b.status;return;
        }
        const reason=prompt((offDateCheckin?'Check-in is outside the booked stay dates.':'Guest is checking out before the booked departure date.')+
          '\\nHotel business date: '+day+' · Booked '+b.checkin+' to '+b.checkout+
          '\\nProvide a review reason of at least 10 characters:');
        if(reason===null){status.value=b.status;return;}
        if(reason.trim().length<10){alert('A date exception requires a meaningful reason.');status.value=b.status;return;}
        body.date_override=true;body.reason=reason.trim();
      }
      if(next==='checked_out'){
        if(!confirm('Confirm the guest has physically departed? Checkout will mark assigned rooms as needing cleaning.')){
          status.value=b.status;return;
        }
        try{
          const folio=await api('/api/bookings/'+b.id+'/folio');
          if(folio.invoice_discrepancy){
            alert('The saved proforma does not match this booking amount. Owner/manager review is required before checkout; the issued document was not changed.');
            status.value=b.status;return;
          }
          if(folio.combined_due_paise>0){
            if(!confirm('Guest has an outstanding folio of '+money(folio.combined_due_paise)+
              '. Confirm checkout with outstanding balance for later follow-up?')){
              status.value=b.status;return;
            }
            body.acknowledge_balance=true;
          }
        }catch(error){alert(error.message);status.value=b.status;return;}
      }
      if(next==='cancelled'){
        const reason=prompt('Reason for cancelling '+b.guest_name+'?');
        if(reason===null){status.value=b.status;return;}
        if(reason.trim().length<3){alert('Provide a short reason for the cancellation.');status.value=b.status;return;}
        if(!confirm('Cancel this reservation? This releases room inventory but does not automatically refund any advance.')){
          status.value=b.status;return;
        }
        body.reason=reason.trim();
      }
      // Persist first, refresh second. A refresh failure does not mean the
      // status transition failed or that a checkout should be attempted again.
      status.disabled=true;row.setAttribute('aria-busy','true');
      let outcome;
      try{
        outcome=await api('/api/bookings/'+b.id+'/status',{method:'PATCH',body:JSON.stringify(body)});
      }catch(error){
        status.disabled=false;row.removeAttribute('aria-busy');
        status.value=b.status;
        alert('Status change not confirmed: '+error.message+'. Refresh the booking ledger before retrying.');
        return;
      }
      try{await load();}
      catch(error){
        row.removeAttribute('aria-busy');
        alert('Booking status saved, but refresh failed: '+error.message+'. Reload to review the status.');
        return;
      }
      if(outcome.warnings?.length)alert(outcome.warnings.join('\\n'));
    };
    stage.append(status,label('small',bookingNextActionCue(b,today),'booking-next-action'));
    const foodDue=Number(b.restaurant_due_paise)>0;
    const due=label('div',undefined,'money');
    if(foodDue){
      due.append(label('strong','Total due '+money(outstandingFolio(b))),
        label('small','Room due '+money(b.due_paise)),label('small','Food due '+money(b.restaurant_due_paise)));
    }else{
      due.append(label('strong',money(b.total_paise)),label('small','Due '+money(outstandingFolio(b))));
    }
    const actions=label('div',undefined,'row-actions');
    const edit=label('button',b.edit_mode==='allocate'?'Assign rooms':'Edit','secondary');edit.disabled=!can('bookings.write')||b.edit_mode==='locked';edit.onclick=()=>openEdit(b);
    const payment=label('button','+ Payment','secondary');
    const pendingPayment=hasPendingPayment(b.id);
    if(pendingPayment)payment.textContent='Recover payment';
    else if(foodDue){
      payment.textContent='+ Room payment';
      payment.hidden=Number(b.due_paise)===0;
    }
    payment.disabled=!can('payments.write')||((b.status==='cancelled'||(workFilter==='outstanding'&&Number(b.due_paise)===0))&&!pendingPayment);
    payment.onclick=()=>addPayment(b);
    const history=label('button','Payments','secondary');history.onclick=()=>showPayments(b);
    const proforma=label('button','Proforma PDF','secondary');proforma.disabled=b.status==='cancelled';
    proforma.onclick=()=>createInvoice(b);
    const folioButton=label('button',workFilter==='outstanding'&&foodDue?'Review / settle folio':'Guest folio','secondary');folioButton.onclick=()=>showFolio(b);
    if(workFilter==='outstanding'&&pendingCombinedId(b.id))folioButton.textContent='Recover settlement';
    const refundButton=label('button','Record refund','secondary');
    refundButton.disabled=!can('refunds.write');
    refundButton.onclick=()=>recordPaymentRefund(b);
    // Three routine actions stay visible. Infrequent actions are one disclosure
    // away instead of six equally weighted controls on every reservation.
    const more=label('details',undefined,'booking-more');
    const moreTitle=label('summary','More actions');
    moreTitle.setAttribute('aria-label','More actions for booking #'+b.id);
    const moreItems=label('div',undefined,'booking-more-actions');
    const notesButton=label('button',(b.pickup_notes||b.stay_notes)?'View / edit notes':'Add pickup / stay notes','secondary');
    notesButton.type='button';
    notesButton.onclick=()=>openBookingNotes(b);
    moreItems.append(notesButton,history,refundButton,proforma);
    if(can('entries.delete')){
      const remove=label('button','Delete entry','secondary');remove.type='button';
      remove.setAttribute('aria-label','Delete unused booking #'+b.id);
      remove.onclick=async()=>{
        if(!confirm('Permanently delete unused booking #'+b.id+' for '+b.guest_name+
          '? Only untouched reservations without payments, invoices, stays or restaurant charges can be removed. This cannot be undone.'))return;
        remove.disabled=true;row.setAttribute('aria-busy','true');
        try{
          await api('/api/bookings/'+b.id,{method:'DELETE',body:JSON.stringify({})});
        }catch(error){
          alert('Booking was not deleted: '+error.message);
          remove.disabled=false;row.removeAttribute('aria-busy');return;
        }
        try{await load();}
        catch(error){alert('Booking deleted, but refresh failed: '+error.message+'. Reload to confirm.');}
      };
      moreItems.append(remove);
    }
    more.append(moreTitle,moreItems);
    if(workFilter==='outstanding'&&Number(b.restaurant_due_paise)>0){
      actions.append(folioButton,edit);
      if(Number(b.due_paise)>0||pendingPayment)moreItems.prepend(payment);
      actions.append(more);
    }else actions.append(edit,payment,folioButton,more);
    row.append(guest,dates,stage,due,actions);list.append(row);
  }
  $('#stat-bookings').textContent=bookings.filter(b=>b.status!=='cancelled').length;
  $('#stat-due').textContent=money(bookings.filter(b=>b.status!=='cancelled').reduce((total,b)=>total+outstandingFolio(b),0));
}
// Incrementally expand only visible DOM cards; every record remains in memory
// for full search, availability, calendar, payments and invoice views.
$('#booking-list-more').onclick=()=>{
  bookingCardVisibleCount+=BOOKING_CARD_BATCH;
  renderBookings();
};
function renderCalendar(){
  if(calendarMode==='month'){renderMonth();return;}
  $('#calendar-week').hidden=false;$('#calendar-month').hidden=true;
  const grid=$('#calendar-grid');grid.replaceChildren();
  const days=Array.from({length:7},(_,i)=>dateISO(addDays(weekStart,i)));
  $('#week-label').textContent=fmtDay(days[0])+' – '+fmtDay(days[6]);
  const corner=label('div','ROOM / DATE','cal-heading');grid.append(corner);
  days.forEach(d=>grid.append(label('div',new Date(d+'T12:00:00').toLocaleDateString('en-IN',{weekday:'short',day:'numeric'}),'cal-heading')));
  for(const room of rooms.filter(r=>r.active)){
    grid.append(label('div',room.name,'cal-room'));
    for(const day of days){
      const matches=bookings.filter(b=>b.status!=='cancelled'&&(b.room_ids||[]).includes(room.id)&&b.checkin<=day&&day<b.checkout);
      const cell=label('div',undefined,'cal-cell');
      if(matches.length){const b=matches[0];const chip=label('button',b.guest_name,'cal-booking');chip.title=b.guest_name+' · '+b.checkin+' to '+b.checkout;chip.onclick=()=>openEdit(b);cell.append(chip);}
      else cell.append(label('span','·','cal-free'));
      grid.append(cell);
    }
  }
  const area=$('#unassigned-calendar');area.replaceChildren();
  const unassigned=bookings.filter(b=>b.status!=='cancelled'&&(b.room_ids||[]).length<b.rooms_count&&b.checkin<dateISO(addDays(weekStart,7))&&b.checkout>days[0]);
  const heading=label('h3','Category reservations awaiting room assignment');area.append(heading);
  if(!unassigned.length)area.append(label('p','None during this week.','muted'));
  for(const b of unassigned){const button=label('button',b.guest_name+' · '+(b.rooms_count-(b.room_ids||[]).length)+' unassigned × '+b.category+' · '+fmtDay(b.checkin)+' – '+fmtDay(b.checkout),'unassigned-chip');button.onclick=()=>openEdit(b);area.append(button);}
}
function renderMonth(){
  $('#calendar-week').hidden=true;
  $('#unassigned-calendar').replaceChildren();
  const grid=$('#calendar-month');grid.hidden=false;grid.replaceChildren();
  const year=weekStart.getFullYear(),month=weekStart.getMonth();
  $('#week-label').textContent=new Date(year,month,1).toLocaleDateString('en-IN',{month:'long',year:'numeric'});
  const labels=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  for(const weekday of labels)grid.append(label('div',weekday,'month-heading'));
  const inventory=rooms.filter(r=>r.active).length;
  for(const item of monthGrid(year,month)){
    const occupied=occupiedRoomCount(bookings,item.date);
    const node=label('button',undefined,'month-day'+(item.inMonth?'':' outside-month'));
    node.type='button';
    node.append(label('strong',String(item.day)),label('span',occupied+' / '+inventory+' rooms'));
    node.setAttribute('aria-label',item.date+': '+occupied+' of '+inventory+' rooms booked');
    node.onclick=()=>{weekStart=new Date(item.date+'T12:00:00');weekStart=addDays(weekStart,-((weekStart.getDay()+6)%7));setCalendarMode('week');};
    grid.append(node);
  }
}
function setCalendarMode(mode){
  calendarMode=mode;
  const button=$('#calendar-mode');
  button.textContent=mode==='week'?'Month view':'Week view';
  button.setAttribute('aria-pressed',String(mode==='month'));
  renderCalendar();
}
function renderMaintenance(){
  const workspace=$('#maintenance-workspace');
  workspace.hidden=!can('maintenance.read');
  if(!can('maintenance.read'))return;
  const form=$('#maintenance-form'),select=$('#maintenance-room'),previous=select.value;
  select.replaceChildren();
  for(const room of rooms.filter(r=>r.active)){
    const option=label('option',room.name);option.value=room.id;select.append(option);
  }
  if([...select.options].some(x=>x.value===previous))select.value=previous;
  $('#maintenance-create').hidden=!can('maintenance.write');
  $('#maintenance-block-choice').hidden=!can('maintenance.manage');
  const list=$('#maintenance-list');list.replaceChildren();
  if(!maintenanceIssues.length)list.append(label('p','No unresolved maintenance issues.','muted'));
  for(const issue of maintenanceIssues){
    const row=label('div',undefined,'maintenance-row');
    const info=label('div');
    info.append(label('strong',issue.room_name+' · '+issue.title));
    const detail=issue.priority.toUpperCase()+' · '+issue.created_by+
      (issue.blocks_room?' · OUT OF SERVICE '+issue.start_date+' to '+issue.end_date:' · Monitoring only');
    info.append(label('small',detail));
    if(issue.note)info.append(label('small',issue.note));
    row.append(info);
    if(can('maintenance.manage')){
      const resolve=label('button','Resolve / release','secondary');
      resolve.type='button';
      resolve.onclick=async()=>{
        if(!confirm('Confirm this maintenance issue is resolved and release any associated room outage?'))return;
        const resolution_note=prompt('Resolution note (optional, max 300 characters):');
        if(resolution_note===null)return;
        try{
          await api('/api/maintenance/'+issue.id+'/resolve',{method:'PATCH',
            body:JSON.stringify({resolution_note})});
          await load();
        }catch(error){$('#maintenance-message').textContent=error.message;}
      };
      row.append(resolve);
    }
    list.append(row);
  }
}
$('#maintenance-block').onchange=()=>{
  $('#maintenance-dates').hidden=!$('#maintenance-block').checked;
  const form=$('#maintenance-form');
  for(const name of ['start_date','end_date'])
    form.elements.namedItem(name).required=$('#maintenance-block').checked;
};
$('#maintenance-form').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget,message=$('#maintenance-message');
  const data=Object.fromEntries(new FormData(form));
  data.room_id=Number(data.room_id);
  data.blocks_room=can('maintenance.manage')&&$('#maintenance-block').checked;
  if(!data.blocks_room){delete data.start_date;delete data.end_date;}
  const submit=form.querySelector('[type=submit]');submit.disabled=true;message.textContent='';
  try{
    await api('/api/maintenance',{method:'POST',body:JSON.stringify(data)});
    form.reset();$('#maintenance-dates').hidden=true;
    message.textContent='Maintenance issue recorded.';
    await load();
  }catch(error){message.textContent=error.message;}
  finally{submit.disabled=false;}
};
// The first page is bounded. Search the whole directory and ignore responses
// for an earlier query, including after a dialog has closed and reopened.
function guestSearch(){
  let revision=0,timer;
  return (query,show,failed)=>{
    const token=++revision;
    clearTimeout(timer);
    if(!query){show(guests);return;}
    timer=setTimeout(async()=>{
      try{
        const matches=await api('/api/guests?q='+encodeURIComponent(query.slice(0,100)),{cache:'no-store'});
        if(token===revision)show(matches);
      }catch{if(token===revision)failed();}
    },180);
  };
}
const directorySearch=guestSearch(),bookingSearch=guestSearch(),invoiceSearch=guestSearch();
const guestFilter=$('#booking-guest-search');
let pickerProfiles=[];
function refreshGuestPicker(selectedId=null,profile=null){
  const dropdown=$('#booking-guest-profile');
  if(selectedId!==null)guestFilter.value='';
  $('#booking-guest-lookup').hidden=guests.length<50||dropdown.disabled;
  const selected=selectedId===null?dropdown.value:String(selectedId);
  const keep=profile||pickerProfiles.find(g=>String(g.id)===selected);
  function populate(rows,empty='No linked guest profile'){
    const id=selectedId===null?dropdown.value:selected;
    const current=pickerProfiles.find(g=>String(g.id)===id)||keep;
    pickerProfiles=rows.slice();
    if(id&&!rows.some(g=>String(g.id)===id)){
      const booking=bookings.find(b=>b.id===editingId);
      const fallback=current&&String(current.id)===id?current:
        {id,name:booking?.guest_name||'Linked guest',company_name:booking?.company_name};
      pickerProfiles.unshift(fallback);
    }
    dropdown.replaceChildren(new Option(empty,''));
    for(const g of pickerProfiles){
      const title=[g.name,g.company_name,g.phone,'#'+g.id].filter(Boolean).join(' · ');
      dropdown.add(new Option(title,g.id));
    }
    dropdown.value=id;
  }
  const q=guestFilter.value.trim();
  if(q)populate([],'Searching…');
  bookingSearch(q,rows=>populate(rows,q&&!rows.length?'No matching profiles':'No linked guest profile'),
    ()=>populate([],'Search unavailable. Try again.'));
}
guestFilter.oninput=()=>refreshGuestPicker();
function renderGuests(){
  const list=$('#guest-list'),q=$('#guest-search').value.trim();
  if(q)list.textContent='Searching…';
  directorySearch(q,renderGuestRows,()=>{list.textContent='Guest search unavailable. Try again.';});
}
function renderGuestRows(entries){
  const list=$('#guest-list');
  list.replaceChildren();
  if(entries.length===50)list.append(label('p','Showing the first 50 matches. Refine your search to narrow the list.','muted'));
  if(!entries.length){list.append(label('p','No matching guest profiles. Add one above; old bookings are never auto-merged.','muted'));return;}
  for(const guest of entries){
    const row=label('div',undefined,'guest-row'),info=label('div');
    info.append(label('strong',guest.name),label('small',
      [guest.phone,guest.email,guest.company_name,guest.stay_count+' linked stay(s)'].filter(Boolean).join(' · ')));
    const actions=label('div',undefined,'guest-actions');
    const history=label('button','Stay history','secondary');history.type='button';
    history.onclick=()=>showGuestStays(guest.id);
    actions.append(history);
    if(can('guests.write')){
      const edit=label('button','Edit','secondary');edit.type='button';
      edit.onclick=()=>{
        const form=$('#guest-form');
        for(const key of ['id','name','phone','email','company_name','preferences'])
          form.elements.namedItem(key).value=guest[key]??'';
        $('#guest-create').open=true;form.elements.namedItem('name').focus();
      };
      actions.append(edit);
      const use=label('button','New booking','secondary');use.type='button';
      use.onclick=()=>{
        window.location.hash='bookings';openNew();
        refreshGuestPicker(guest.id,guest);applyGuestSelection();
      };
      actions.append(use);
    }
    if(can('entries.delete')){
      const remove=label('button','Delete profile','secondary');remove.type='button';
      remove.disabled=guest.stay_count>0;
      remove.title=guest.stay_count>0?'Guest has linked stays and cannot be deleted':'Delete unused profile';
      remove.onclick=async()=>{
        if(!confirm('Permanently delete unused guest profile '+guest.name+'? This cannot be undone.'))return;
        remove.disabled=true;row.setAttribute('aria-busy','true');
        try{await api('/api/guests/'+guest.id,{method:'DELETE',body:JSON.stringify({})});}
        catch(error){alert('Guest profile was not deleted: '+error.message);
          remove.disabled=false;row.removeAttribute('aria-busy');return;}
        try{await load();}
        catch(error){alert('Guest deleted, but refresh failed: '+error.message+'. Reload to confirm.');}
      };
      actions.append(remove);
    }
    row.append(info,actions);list.append(row);
  }
}
async function showGuestStays(id){
  const container=$('#guest-stays');container.hidden=false;container.replaceChildren();
  try{
    const {guest,stays}=await api('/api/guests/'+id+'/stays');
    container.append(label('h3',guest.name+' · linked stays'));
    if(!stays.length)container.append(label('p','No bookings linked yet. Existing historical reservations are unchanged.','muted'));
    for(const stay of stays){
      const row=label('div',undefined,'home-activity');
      row.append(label('strong',stay.checkin+' → '+stay.checkout),
        label('span',stay.rooms_count+' room(s) · '+stay.status+' · '+stay.category));
      container.append(row);
    }
  }catch(error){container.append(label('p',error.message,'muted'));}
}
function applyGuestSelection(){
  const selected=pickerProfiles.find(g=>String(g.id)===$('#booking-guest-profile').value);
  if(!selected)return;
  $('#booking-form').elements.namedItem('guest_name').value=selected.name;
  $('#booking-form').elements.namedItem('company_name').value=selected.company_name||'';
}
$('#booking-guest-profile').onchange=applyGuestSelection;
$('#guest-search').oninput=renderGuests;
$('#guest-reset').onclick=()=>{$('#guest-form').reset();$('#guest-create').open=false;$('#guest-message').textContent='';};
$('#guest-form').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget,message=$('#guest-message');
  const data=Object.fromEntries(new FormData(form)),id=data.id;
  delete data.id;
  const button=form.querySelector('[type=submit]');button.disabled=true;message.textContent='';
  try{
    await api(id?'/api/guests/'+id:'/api/guests',{method:id?'PATCH':'POST',body:JSON.stringify(data)});
    form.reset();$('#guest-create').open=false;await load();
  }catch(error){message.textContent=error.message;}
  finally{button.disabled=false;}
};
let roomReadinessFilter='all';
function needsRoomAttention(room){
  return room.housekeeping_status==='dirty'||room.housekeeping_status==='cleaning'||Boolean(room.out_of_service_today);
}
function setRoomReadinessFilter(value){
  if(!['all','attention','ready'].includes(value))return;
  roomReadinessFilter=value;
  renderRooms();
}
for(const button of document.querySelectorAll('[data-room-filter]')){
  button.onclick=()=>setRoomReadinessFilter(button.dataset.roomFilter);
}
function renderRooms(){
  const list=$('#room-list');list.replaceChildren();
  for(const button of document.querySelectorAll('[data-room-filter]')){
    button.setAttribute('aria-pressed',String(button.dataset.roomFilter===roomReadinessFilter));
  }
  const visible=rooms.filter(room=>roomReadinessFilter==='all'||
    (roomReadinessFilter==='attention'?needsRoomAttention(room):
      room.housekeeping_status==='ready'&&!room.out_of_service_today));
  $('#room-readiness-count').textContent=visible.length+' of '+rooms.length+' physical rooms shown';
  if(!visible.length)list.append(label('p','No rooms match this readiness filter.','muted'));
  for(const room of visible){
    const row=label('form',undefined,'room-row');
    row.id='room-record-'+room.id;
    const name=label('input');name.value=room.name;name.maxLength=80;name.setAttribute('aria-label','Room name');
    const category=label('input');category.value=room.category;category.maxLength=80;category.setAttribute('aria-label','Room category');
    const save=label('button','Save room','secondary');save.type='submit';
    save.disabled=!can('rooms.write');
    name.disabled=!can('rooms.write');category.disabled=!can('rooms.write');
    const state=label('select');
    state.setAttribute('aria-label','Housekeeping state for '+room.name);
    for(const [value,title] of [['ready','Ready'],['dirty','Needs cleaning'],['cleaning','Cleaning']]){
      const option=label('option',title);option.value=value;state.append(option);
    }
    const originalState=room.housekeeping_status||'ready';
    state.value=originalState;
    state.disabled=!can('housekeeping.write');
    const saveState=label('button','Update housekeeping','secondary');
    saveState.type='button';saveState.disabled=true;
    const stateSummary=label('small','Current housekeeping: '+
      (originalState==='dirty'?'Needs cleaning':originalState==='cleaning'?'Cleaning':'Ready'),
      'room-state-summary');
    const updateStateButton=()=>{saveState.disabled=!can('housekeeping.write')||state.value===originalState;};
    state.onchange=updateStateButton;
    saveState.onclick=async()=>{
      if(state.value==='ready'&&room.housekeeping_status!=='ready'&&!confirm(
        'Confirm '+room.name+' is physically inspected and ready for guests?'))return;
      saveState.disabled=true;
      try{
        await api('/api/housekeeping/'+room.id,{method:'PATCH',
          body:JSON.stringify({status:state.value})});
        await load();
      }catch(error){
        alert(error.message);state.value=originalState;updateStateButton();
      }
    };
    const today=hotelToday();
    const isCheckedIn=bookings.some(b=>b.status==='checked_in' &&
      (b.room_ids||[]).includes(room.id) && b.checkin<=today);
    const operational=label('div',undefined,'room-operational-context');
    operational.append(label('strong',isCheckedIn?'Guest checked in':'No confirmed in-house guest'));
    operational.append(stateSummary);
    if(room.out_of_service_today)
      operational.append(label('small','Out of service today','room-outage-label'));
    row.append(operational,name,category,save,state,saveState);
    row.onsubmit=async e=>{e.preventDefault();try{await api('/api/rooms/'+room.id,{method:'PATCH',body:JSON.stringify({name:name.value,category:category.value})});await load();}catch(error){alert(error.message);}};
    list.append(row);
  }
  const categorySelect=$('#category-select');
  const existing=categorySelect.value;
  categorySelect.replaceChildren(...[...new Set(rooms.filter(x=>x.active).map(x=>x.category))].map(c=>{const option=label('option',c);option.value=c;return option;}));
  if([...categorySelect.options].some(o=>o.value===existing))categorySelect.value=existing;
  // A workspace refresh must preserve in-progress choices in both editors.
  const selected=$('#booking-dialog').open?[...$('#room-assignment-list').querySelectorAll('input:checked')].map(input=>Number(input.value)):[];
  updateRoomOptions(selected);
}
function updateRoomOptions(selected=[]){
  const list=$('#room-assignment-list'),category=$('#category-select').value;
  const chosen=new Set(selected.map(Number));
  list.replaceChildren();
  for(const room of rooms.filter(r=>r.active&&r.category===category)){
    const item=label('label',undefined,'room-choice');
    const checkbox=label('input');checkbox.type='checkbox';checkbox.value=room.id;checkbox.checked=chosen.has(room.id);
    item.append(checkbox,label('span',room.name+(room.out_of_service_today?' · Out of service today':'')));
    if((room.out_of_service_today&&!checkbox.checked)||(editingBookingReview?.allocationOnly&&editingBookingReview.roomIds.includes(room.id)))checkbox.disabled=true;
    list.append(item);
  }
  if(!list.children.length)list.append(label('p','Set up physical rooms for this category first.','muted'));
}
/* Asia/Kolkata is the business date even when the browser machine uses another zone. */
function hotelDateAt(instant){
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{
    timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'
  }).formatToParts(instant).filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));
  return parts.year+'-'+parts.month+'-'+parts.day;
}
function hotelToday(){return hotelDateAt(new Date());}
/* Read-only seven-room situational awareness; statuses are intentionally independent.
   Reserved does not mean physically occupied and vacant does not mean guest-ready. */
function renderTodayRoomBoard(today){
  const panel=$('#today-room-board');
  if(!panel)return;
  panel.hidden=!can('rooms.read');
  if(!can('rooms.read'))return;
  const list=$('#today-room-cards');list.replaceChildren();
  for(const room of rooms.filter(r=>r.active)){
    const current=bookings.find(b=>b.status==='checked_in' &&
      (b.room_ids||[]).includes(room.id) && b.checkin<=today);
    const reserved=bookings.find(b=>b.status==='reserved' &&
      (b.room_ids||[]).includes(room.id) && b.checkin<=today && today<b.checkout);
    const readiness=room.housekeeping_status==='dirty'?'Needs cleaning':
      room.housekeeping_status==='cleaning'?'Cleaning':'Ready';
    const occupancy=current?'Checked in':reserved?'Reserved tonight':'No assigned stay tonight';
    const card=label('article',undefined,'today-room-card');
    if(room.out_of_service_today)card.classList.add('room-blocked');
    const head=label('div',undefined,'today-room-card-head');
    head.append(label('strong',room.name),label('span',room.category,'today-room-category'));
    card.append(head);
    card.append(label('p',occupancy,'today-room-occupancy'));
    card.append(label('p','Housekeeping: '+readiness,'today-room-readiness'));
    if(room.out_of_service_today)card.append(label('p','Out of service today','today-room-alert'));
    if(current)card.append(label('small','Guest checked in · '+current.checkout+' departure'));
    else if(reserved)card.append(label('small','Reservation scheduled; check-in not confirmed'));
    list.append(card);
  }
  if(!list.children.length)list.append(label('p','No active room records. Check inventory setup.','muted'));
}
function openFilteredBookingQueue(filter){
  $('#booking-work-filter').value=filter;
  $('#booking-status-filter').value='all';
  $('#search').value='';
  renderBookings();
  workspaceNavigator.navigate('bookings','bookings');
}
function openRoomAttention(){
  roomReadinessFilter='attention';
  renderRooms();
  workspaceNavigator.navigate('rooms','rooms');
}
function renderTodayAttention(today){
  const panel=$('#today-attention'),items=$('#today-attention-items');
  items.replaceChildren();
  const count=todayAttention({bookings:can('bookings.read')?bookings:[],
    rooms:can('rooms.read')?rooms:[],
    maintenanceIssues:can('maintenance.read')?maintenanceIssues:[],
    restaurantBills:can('restaurant.read')?restaurantBills:[],today});
  const tasks=[
    ['arrivals',count.arrivals,'Arrivals to check in','bookings.read',()=>openFilteredBookingQueue('arrivals')],
    ['departures',count.departures,'Departures due or overdue','bookings.read',()=>openFilteredBookingQueue('departures')],
    ['unassigned',count.unassigned,'Reservations awaiting room assignment','bookings.read',()=>openFilteredBookingQueue('unassigned')],
    ['rooms',count.rooms,'Rooms needing cleaning or out of service','rooms.read',openRoomAttention],
    ['urgentMaintenance',count.urgentMaintenance,'Urgent unresolved maintenance','maintenance.read',()=>{
      workspaceNavigator.navigate('rooms','maintenance-workspace');
    }],
    ['unmatched',count.unmatched,'Restaurant room charges awaiting guest verification','restaurant.read',()=>{
      restaurantBillFilter='unmatched';
      restaurantHistoryLimit=15;
      renderRestaurantHistory();
      workspaceNavigator.navigate(isRestaurantCashier()?'restaurant':'restaurant-admin','restaurant-history-section');
    }]
  ];
  const shown=tasks.filter(([,n,,permission])=>n>0&&can(permission));
  panel.hidden=shown.length===0;
  for(const [,n,title,,action] of shown){
    const button=label('button',undefined,'today-attention-action secondary');
    button.type='button';
    button.append(label('strong',String(n)),label('span',title));
    button.setAttribute('aria-label',n+' '+title+'. Open existing records.');
    button.onclick=action;
    items.append(button);
  }
  if(can('system.health.read')&&backupStatus?.needs_attention){
    panel.hidden=false;
    const warning=label('button',undefined,'today-attention-action secondary');
    warning.type='button';
    warning.append(label('strong','!'),label('span','Encrypted backup needs review'));
    warning.setAttribute('aria-label',backupStatus.detail+'. Open hotel settings.');
    warning.title=backupStatus.detail+'; on the Mac run npm run doctor and recovery:drill';
    warning.onclick=()=>{window.location.hash='business-settings';};
    items.append(warning);
  }
  if(can('finance.read')&&closeAttention.length){
    panel.hidden=false;
    const warning=label('button',undefined,'today-attention-action secondary');
    warning.type='button';
    warning.append(label('strong',String(closeAttention.length)),
      label('span','Daily closings need discrepancy review'));
    warning.setAttribute('aria-label','Open financial closing review for '+closeAttention[0].business_date);
    warning.onclick=()=>{
      $('#home-closing').open=true;
      const date=$('#daily-close-form').elements.namedItem('business_date');
      date.value=closeAttention[0].business_date;
      date.dispatchEvent(new Event('change'));
      workspaceNavigator.navigate('dashboard','home-closing');
    };
    items.append(warning);
  }
}
function renderDeskActions(){
  const actions=$('#desk-actions');
  actions.replaceChildren();
  function action(id,title,hint,run){
    const button=label('button',undefined,'desk-task');
    button.type='button';button.id=id;
    const icon=label('span',undefined,'task-symbol');
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');
    const path=document.createElementNS(svg.namespaceURI,'path');
    path.setAttribute('d',{
      'desk-receive':'M19 5L5 19M5 7V19H17',
      'desk-pay':'M5 19L19 5M7 5H19V17',
      'desk-invoice':'M5 3H15L19 7V21H5ZM14 3V8H19M9 12H15M9 16H14',
      'desk-food':'M3 3V8Q3 12 7 12Q11 12 11 8V3M7 3V21M19 3Q15 5 15 14H19M19 3V21'
    }[id]);
    svg.append(path);icon.append(svg);
    icon.setAttribute('aria-hidden','true');
    button.append(icon,label('strong',title),label('small',hint));
    button.onclick=run;actions.append(button);
  }
  if(can('payments.write')&&canVisitView('bookings'))
    action('desk-receive','Receive money','Choose an outstanding stay',()=>openFilteredBookingQueue('outstanding'));
  if(can('finance.write'))action('desk-pay','Pay money','Record an expense or print a voucher',()=>{
    const panel=$('#home-expenses');
    panel.open=true;
    const amount=$('#expense-amount');
    amount.focus({preventScroll:true});
    panel.scrollIntoView({block:'start'});
    // A short phone viewport can place the focused field beneath fixed navigation.
    // Keep the date/category in view when possible; otherwise reveal the amount.
    const nav=$('#mobile-shortcuts');
    const lowerEdge=Math.min(window.innerHeight,
      nav.getClientRects().length?nav.getBoundingClientRect().top:window.innerHeight);
    const field=amount.getBoundingClientRect();
    if(field.top<0||field.bottom>lowerEdge)amount.scrollIntoView({block:'center'});
  });
  if(can('invoices.write')&&canVisitView('invoices'))
    action('desk-invoice','Create proforma','Download without booking',openDirectProforma);
  if(canVisitView('restaurant'))action('desk-food','Restaurant bill','Open the current order',()=>{
    $('#restaurant-jump-new').click();
    workspaceNavigator.navigate('restaurant','menu-search');
  });
  else if(canVisitView('restaurant-admin'))
    action('desk-food','Restaurant bills','Review saved bills',()=>
      workspaceNavigator.navigate('restaurant-admin','restaurant-history-search'));
}
function renderDashboard(){
  if(!currentUser)return;
  renderDeskActions();
  const firstName=currentUser.display_name.split(/\s+/)[0];
  const now=new Date();
  const hour=Number(new Intl.DateTimeFormat('en-GB',{hour:'2-digit',hourCycle:'h23',timeZone:'Asia/Kolkata'}).format(now));
  $('#desk-date').textContent=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',
    weekday:'long',day:'numeric',month:'long',year:'numeric'}).format(now);
  const greeting=hour<12?'Good morning':hour<17?'Good afternoon':'Good evening';
  $('#home-welcome').textContent=greeting+', '+firstName;
  const cashier=currentUser.role==='cashier';
  $('#home-guidance').textContent=cashier?
    'Restaurant sales, guest room charges and your next action.':
    'Keep arrivals, room availability and guest balances under control.';
  const primary=$('#home-primary');
  if(can('bookings.write')){
    primary.textContent='+ New booking';primary.href='#bookings';
    primary.onclick=event=>{event.preventDefault();window.location.hash='bookings';openNew();};
  }else if(can('restaurant.write')){
    primary.textContent='+ New food bill';primary.href='#restaurant';primary.onclick=null;
  }else{primary.textContent='My profile';primary.href='#profile';primary.onclick=null;}
  const today=hotelToday();
  const todaysSales=restaurantBills.filter(b=>{
    const stamp=String(b.created_at||'').replace(' ','T')+'Z';
    return Number.isFinite(Date.parse(stamp))&&hotelDateAt(new Date(stamp))===today;
  });
  const stays=stayMetrics(bookings,today);
  const kpis=can('bookings.read')?[
    ['Booked tonight',stays.booked_rooms_tonight+' / 7','Reserved capacity, not physical occupancy'],
    ['In-house rooms',stays.in_house_rooms+' / 7','Guests actually checked in','in_house'],
    ['Arrivals pending',stays.arrivals_pending,'Reservations awaiting check-in today','arrivals'],
    ['Departures pending',stays.departures_pending,'Checked-in departures due or overdue','departures'],
    ['Outstanding',money(stays.guest_outstanding_paise),'Unsettled accommodation and linked food balances','outstanding']
  ]:[
    ['Food bills today',todaysSales.length,'Saved locally'],
    ['Gross today',money(todaysSales.reduce((n,b)=>n+b.total_paise,0)),'Recorded sales'],
    ['Menu items',menu.length,'Available to sell'],
    ['Unmatched charges',restaurantBills.filter(b=>b.payment_method==='room'&&b.booking_id===null).length,'Need guest verification']
  ];
  const grid=$('#home-kpis');grid.replaceChildren();
  for(const [name,value,note,queue] of kpis){
    const card=label('article',undefined,'home-kpi');
    const heading=label(queue?'button':'span',name);
    if(queue){
      heading.type='button';
      heading.onclick=()=>openFilteredBookingQueue(queue);
    }
    card.append(heading,label('strong',String(value)),label('small',note));
    grid.append(card);
  }
  renderTodayRoomBoard(today);
  renderTodayAttention(today);
  renderShiftHandover(today);
  const actions=$('#home-actions');actions.replaceChildren();
  const options=[
    ['#bookings','Booking calendar','Manage stays and room allocations','bookings.read'],
    [isRestaurantCashier()?'#restaurant':'#restaurant-admin',isRestaurantCashier()?'Restaurant POS':'Restaurant management',isRestaurantCashier()?'New bill and saved receipts':'Manage menu, receipts and tables',isRestaurantCashier()?'restaurant.pos':'menu.manage'],
    ['#invoices','Proforma invoices','Review and download hotel PDFs','invoices.read'],
    ['#rooms','Room inventory','See your seven accommodation units','rooms.read'],
    ['#guests','Returning guests','Profiles and linked stay history','guests.read'],
    ['#profile','My profile','Account details and staff permissions','profile.read']
  ];
  for(const [href,name,detail,permission] of options){
    if(!can(permission))continue;
    const link=label('a',undefined,'home-action');link.href=href;
    const content=label('div');content.append(label('strong',name),label('small',detail));
    link.append(content,label('span','›'));actions.append(link);
  }
  const activity=$('#home-activity');activity.replaceChildren();
  const events=can('bookings.read')?bookings.slice(0,5).map(b=>({
    title:b.guest_name,detail:b.checkin+' → '+b.checkout+' · '+b.status
  })):restaurantBills.slice(0,5).map(b=>({
    title:'Food bill #'+b.id,detail:money(b.total_paise)+' · '+b.payment_method
  }));
  if(!events.length){
    const empty=label('div',undefined,'home-empty');
    empty.append(label('strong','Nothing recorded yet'),label('p',
      can('bookings.write')?'Create your first test reservation to populate this dashboard.':
      can('restaurant.write')?'Import your menu, then save a test food bill.':'No recent activity available for your role.'));
    activity.append(empty);
  }
  for(const item of events){
    const row=label('div',undefined,'home-activity');
    row.append(label('strong',item.title),label('span',item.detail));
    activity.append(row);
  }
}
function renderShiftHandover(today){
  const panel=$('#shift-handover'),list=$('#shift-handover-items');
  const access={bookings:can('bookings.read'),rooms:can('rooms.read'),
    restaurant:can('restaurant.read'),maintenance:can('maintenance.read'),
    finance:can('finance.read'),health:can('system.health.read')};
  panel.hidden=!Object.values(access).some(Boolean);
  if(panel.hidden)return;
  const alerts=shiftHandover({
    today,
    bookings:access.bookings?bookings:[],
    rooms:access.rooms?rooms:[],
    restaurantBills:access.restaurant?restaurantBills:[],
    maintenanceIssues:access.maintenance?maintenanceIssues:[],
    backupStatus:access.health?backupStatus:null,
    closeAttention:access.finance?closeAttention:[],
    access
  });
  $('#shift-handover-summary').textContent='Shift handover · '+alerts.length+
    (alerts.length===1?' item to review':' items to review');
  list.replaceChildren();
  if(!alerts.length){
    list.append(label('p','No pending work found in the current loaded records.','muted'));
    return;
  }
  for(const entry of alerts.slice(0,18)){
    const button=label('button',undefined,'shift-handover-row secondary'+
      (entry.severity==='urgent'?' shift-handover-urgent':''));
    button.type='button';
    button.append(label('strong',entry.title),label('span',entry.reason));
    button.setAttribute('aria-label',entry.title+'. '+entry.reason+'. Open source records.');
    button.onclick=()=>{
      const booking=bookings.find(b=>b.id===entry.record_id);
      if(entry.kind==='notes'&&booking)return openBookingNotes(booking);
      if(entry.kind==='arrival'&&booking){
        if(booking.checkin<today)return openEdit(booking);
        return openFilteredBookingQueue('arrivals');
      }
      if(entry.kind==='departure')return openFilteredBookingQueue('departures');
      if(entry.kind==='allocation')return openFilteredBookingQueue('unassigned');
      if(entry.kind==='readiness'){
        // Navigate to the exact existing physical room. A tomorrow maintenance
        // block need not be marked "out of service today" in the room list.
        roomReadinessFilter='all';
        renderRooms();
        const room=rooms.find(r=>r.id===entry.first_room_id);
        return workspaceNavigator.navigate('rooms',room?
          'room-record-'+room.id:'room-list');
      }
      if(entry.kind==='room')return openRoomAttention();
      if(entry.kind==='maintenance')
        return workspaceNavigator.navigate('rooms','maintenance-workspace');
      if(entry.kind==='restaurant'){
        restaurantBillFilter='unmatched';
        $('#restaurant-history-search').value='';
        restaurantHistoryLimit=Math.max(15,restaurantBills.length);
        renderRestaurantHistory();
        return workspaceNavigator.navigate('restaurant','restaurant-bill-'+entry.record_id);
      }
      if(entry.kind==='closing'){
        $('#home-closing').open=true;
        deskClosingDate.value=entry.record_id;
        deskClosingDate.dispatchEvent(new Event('change'));
        return workspaceNavigator.navigate('dashboard','home-closing');
      }
      if(entry.kind==='backup')return can('system.update')?
        workspaceNavigator.navigate('profile','backup-center'):
        workspaceNavigator.navigate('business-settings');
    };
    list.append(button);
  }
  if(alerts.length>18)
    list.append(label('p',(alerts.length-18)+' more items. Use the existing work queues to review all records.','muted'));
}
function currentHotelMonth(){
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{
    timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit'
  }).formatToParts(new Date()).filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
  const year=Number(parts.year),month=Number(parts.month);
  const next=new Date(Date.UTC(year,month,1)).toISOString().slice(0,10);
  return {start:parts.year+'-'+parts.month+'-01',end:next};
}
async function renderRoomPerformance(){
  const panel=$('#home-room-performance');
  if(!can('analytics.read')){panel.hidden=true;return;}
  panel.hidden=false;
  const form=$('#room-performance-form');
  const start=form.elements.namedItem('start'),end=form.elements.namedItem('end');
  if(!start.value||!end.value){
    const defaults=currentHotelMonth();start.value=defaults.start;end.value=defaults.end;
  }
  const grid=$('#room-performance-kpis'),status=$('#room-performance-status');
  grid.replaceChildren();status.textContent='';
  try{
    const report=await api('/api/analytics/rooms?start='+encodeURIComponent(start.value)+
      '&end='+encodeURIComponent(end.value));
    const cards=[
      ['Booked occupancy',report.booking_occupancy_percent===null?'—':
        report.booking_occupancy_percent.toFixed(2)+'%',report.booked_room_nights+' of '+
        report.available_room_nights+' room-nights'],
      ['Gross ADR',report.gross_adr_paise===null?'—':money(report.gross_adr_paise),
        'GST-inclusive value / booked room-night'],
      ['Gross RevPAR',report.gross_revpar_paise===null?'—':money(report.gross_revpar_paise),
        'GST-inclusive value / available room-night'],
      ['Booked accommodation',money(report.gross_booked_accommodation_paise),
        report.blocked_room_nights+' room-night(s) out of service']
    ];
    for(const [name,value,note] of cards){
      const card=label('article',undefined,'home-kpi');
      const heading=label(queue?'button':'span',name);
    if(queue){
      heading.type='button';
      heading.onclick=()=>openFilteredBookingQueue(queue);
    }
    card.append(heading,label('strong',String(value)),label('small',note));
      grid.append(card);
    }
    status.textContent='Reservation-based performance, not actual guest occupancy, tax-exclusive revenue or cash received.';
  }catch(error){status.textContent='Unable to calculate room performance: '+error.message;}
}
$('#room-performance-form').onsubmit=async event=>{
  event.preventDefault();await renderRoomPerformance();
};
// Keep automatic date defaults separate from cashier-selected historical dates
// and incomplete/pending writes. Traffic from another device never changes inputs.
const deskExpenseDate=$('#expense-form').elements.namedItem('business_date');
const deskClosingDate=$('#daily-close-form').elements.namedItem('business_date');
const deskCashbookDate=$('#cashbook-date');
const deskRestaurantDate=$('#restaurant-reconciliation-date');
for(const field of [deskExpenseDate,deskClosingDate,deskCashbookDate,deskRestaurantDate])
  field.addEventListener('input',()=>{field.dataset.dateChoice='operator';if(financeDeskDay)syncDeskDates(financeDeskDay);});
function deskFormHasDraft(form){
  if(form.dataset.pendingRequestId)return true;
  if(form.id==='expense-form'&&can('finance.write')){
    try{if(localStorage.getItem(expenseIntentKey()))return true;}catch{}
  }
  const fields=form.elements;
  return form.id==='expense-form'?
    ['amount','payee','note'].some(name=>fields.namedItem(name).value!==''):
    fields.namedItem('opening_cash').value!=='0'||['counted_cash','note'].some(name=>fields.namedItem(name).value!=='')||
      ['acknowledge_discrepancy','acknowledge_unrecorded'].some(name=>fields.namedItem(name).checked);
}
function syncDeskDates(today){
  function update(field,noteId){
    const old=field.value,autoDay=field.dataset.autoDay;
    const draft=field.form&&deskFormHasDraft(field.form);
    if((!old&&!autoDay&&field.dataset.dateChoice!=='operator')||
       (old===autoDay&&field.dataset.dateChoice!=='operator'&&!draft&&(field===deskCashbookDate||document.activeElement!==field))){
      field.value=today;field.dataset.autoDay=today;
    }
    if(noteId){
      const note=$('#'+noteId),historical=Boolean(field.value&&field.value!==today);
      note.hidden=!historical;
      note.textContent=historical?'Business date '+field.value+' differs from today ('+today+'). Review the date before recording. Your selected date and draft have been retained.':'';
    }
    return old!==field.value;
  }
  update(deskCashbookDate);
  update(deskRestaurantDate);
  const expenseChanged=update(deskExpenseDate,'expense-date-awareness');
  const closeChanged=update(deskClosingDate,'close-date-awareness');
  if(expenseChanged&&$('#home-expenses').open)void renderExpenseList();
  if(closeChanged&&$('#home-closing').open)void renderDailyClose();
}
let cashbookRevision=0;
let financeDeskDay='',financeDeskReport=null;
function clearDeskSummary(text){
  for(const id of ['home-cash-change','home-collections-net','desk-out','home-collections-note'])$('#'+id).textContent='—';
  $('#desk-warning').hidden=false;$('#desk-warning').textContent=text;
}
function paintDeskSummary(report,today){
  const preview=prepareDailyClosing(report);
  $('#home-cash-change').textContent=money(preview.cash_net_movement_paise);
  $('#home-collections-net').textContent=money(report.net_collections_paise);
  $('#desk-out').textContent=money(report.expenses_paid_paise);
  $('#home-collections-note').textContent=money(report.net_cash_movement_paise);
  $('#desk-warning').hidden=!report.unrecorded_method_paise;
  $('#desk-warning').textContent='Review missing payment method · '+money(report.unrecorded_method_paise);
  $('#desk-finance-date').textContent='Business date '+today+(hotelToday()!==today?
    ' · Your device date differs. Hotel host date used.':'');
}
async function renderCashbook(){
  const revision=++cashbookRevision;
  const list=$('#cashbook-rows'),status=$('#cashbook-status');
  if(!can('finance.read'))return;
  const open=$('#home-cashbook').open;
  const chosen=deskCashbookDate.value,manual=deskCashbookDate.dataset.dateChoice==='operator';
  const method=$('#cashbook-method').value,department=$('#cashbook-department').value;
  if(open){
    list.replaceChildren();status.textContent=(!manual||chosen)?'Loading register…':'Choose a business date.';
  }
  try{
    const query=new URLSearchParams();
    if(open){if(manual){if(chosen)query.set('date',chosen);}else query.set('register','today');}
    const snapshot=await api('/api/finance/desk?'+query,{cache:'no-store'});
    if(revision!==cashbookRevision)return;
    if(open&&(!$('#home-cashbook').open||(deskCashbookDate.dataset.dateChoice==='operator')!==manual||
      (manual&&deskCashbookDate.value!==chosen)||$('#cashbook-method').value!==method||
      $('#cashbook-department').value!==department)){void renderCashbook();return;}
    const today=snapshot.report.business_date;
    const date=snapshot.register_date;
    if(open&&date!==(manual?(chosen||null):today))throw new Error('Finance snapshot date did not match the register selection.');
    financeDeskDay=today;financeDeskReport=snapshot.report;
    syncDeskDates(today);
    paintDeskSummary(snapshot.report,today);
    renderRestaurantOverview();
    if($('#home-closing').open&&deskClosingDate.value===today)
      void renderDailyClosePreparation(snapshot.report);
    if(!open||!date)return;
    const rows=document.createDocumentFragment();
    let received=0,paid=0;
    for(const item of snapshot.register){
      if((method&&method!==item.method)||(department&&department!==item.department))continue;
      const amount=item.signed_paise;
      if(amount<0)paid-=amount;else received+=amount;
      if(!Number.isSafeInteger(received)||!Number.isSafeInteger(paid))
        throw new Error('Register total exceeds the supported range.');
      const row=label('div',undefined,'cashbook-row');
      const ref=item.kind==='Expense'?voucherNumber({business_date:date,id:item.source_id}):'#'+item.source_id;
      const source=label('div');
      source.append(label('strong',item.party||item.kind),label('small',item.kind+' '+ref));
      row.append(source,label('span',item.department,'book-dept'),label('span',item.method.toUpperCase(),'book-method'),
        label('strong',(amount>0?'+':'')+money(amount),amount<0?'outflow':'inflow'));
      rows.append(row);
    }
    status.textContent=date+' · '+(rows.childElementCount?
      'In '+money(received)+' · Out '+money(paid)+' · Change '+money(received-paid):
      'No entries match these filters.');
    list.append(rows);
  }catch(error){if(revision===cashbookRevision){
    clearDeskSummary('Finance snapshot unavailable: '+error.message);
    financeDeskReport=null;renderRestaurantOverview();
    if(deskRestaurantDate.dataset.dateChoice!=='operator'){deskRestaurantDate.value='';delete deskRestaurantDate.dataset.autoDay;}
    if($('#home-closing').open&&!closingSaveBusy)clearClosingPreparation('Refresh the ledger before comparing cash.');
    if(open)status.textContent=error.message;
  }}
}
$('#home-cashbook').ontoggle=renderCashbook;
deskCashbookDate.onchange=renderCashbook;
$('#cashbook-method').onchange=renderCashbook;
$('#cashbook-department').onchange=renderCashbook;
$('#cashbook-refresh').onclick=renderCashbook;
async function renderCollections(){
  $('#home-cashbook').hidden=!can('finance.read');
  const panel=$('#home-collections');
  $('#home-expenses').hidden=!can('finance.write');
  $('#home-closing').hidden=!can('finance.write');
  if(!can('finance.read')){panel.hidden=true;cashbookRevision++;return;}
  panel.hidden=false;
  await renderCashbook();
}
// Opening/entering a form also refreshes its date immediately, not just on the timer.
for(const id of ['home-expenses','home-closing']){
  $('#'+id).addEventListener('toggle',()=>{if($('#'+id).open&&can('finance.read'))void renderCashbook();});
  $('#'+id).addEventListener('focusin',()=>{if(can('finance.read')){if(financeDeskDay)syncDeskDates(financeDeskDay);void renderCashbook();}});
}
function refreshVisibleDesk(){
  if(!document.hidden&&can('finance.read')&&(!$('#dashboard').hidden||!$('#restaurant-admin').hidden)){
    void renderCashbook();
    if(!$('#dashboard').hidden&&$('#home-closing').open&&deskClosingDate.value!==financeDeskDay)void renderDailyClosePreparation();
  }
}
window.addEventListener('focus',refreshVisibleDesk);
window.addEventListener('hashchange',()=>setTimeout(refreshVisibleDesk,0));
setInterval(refreshVisibleDesk,30000);
function voucherNumber(entry){
  return 'PV-'+entry.business_date.slice(0,4)+'-'+String(entry.id).padStart(4,'0');
}
function voucherButton(entry){
  const button=label('button','Print '+voucherNumber(entry),'secondary voucher-print');
  button.type='button';
  button.onclick=()=>{
    if(!can('finance.read'))return;
    const sheet=$('#payment-voucher');
    sheet.replaceChildren(label('strong','Garh Jaisal Haveli'),
      label('h1',entry.method==='cash'?'Cash payment voucher':'Payment voucher'));
    const fields=label('dl');
    for(const [name,value] of [
      ['Voucher',voucherNumber(entry)],['Date',entry.business_date],
      ['Paid to',entry.payee||'______________________'],['Amount',money(entry.amount_paise)],
      ['Department',entry.department],['Method',entry.method.toUpperCase()],['Category',entry.category],
      ['Purpose',entry.note||'—'],['Recorded by',entry.actor_username]
    ])fields.append(label('dt',name),label('dd',value));
    const signatures=label('footer');
    for(const name of ['Prepared by','Authorised by','Received by'])signatures.append(label('span',name));
    sheet.append(fields,signatures);
    document.body.classList.add('printing-voucher');
    window.print();
  };
  return button;
}
window.addEventListener('afterprint',()=>{
  document.body.classList.remove('printing-voucher');
  $('#payment-voucher').replaceChildren();
});
const payeeField=$('#expense-form').elements.namedItem('payee');
let vendorRevision=0,namesRevision=0;
async function refreshVendorNames(){
  if(!can('finance.read'))return;
  const revision=++namesRevision;
  try{
    const names=await api('/api/finance/vendors');
    if(revision!==namesRevision)return;
    $('#vendor-names').replaceChildren(...names.map(name=>new Option(name,name)));
    updateVendorSelection();
  }catch{
    // Manual entry must still work when the suggestion request fails.
    if(revision===namesRevision)$('#vendor-names').replaceChildren();
  }
}
function updateVendorSelection(){
  vendorRevision++;
  const name=payeeField.value.trim().toLowerCase();
  const history=$('#vendor-history');
  history.open=false;
  history.hidden=!name||!Array.from($('#vendor-names').options).some(o=>o.value.toLowerCase()===name);
  $('#vendor-title').textContent='Payment history · '+payeeField.value.trim();
  $('#vendor-entries').replaceChildren();
}
$('#home-expenses').addEventListener('toggle',()=>{
  if($('#home-expenses').open)void refreshVendorNames();
});
payeeField.addEventListener('input',updateVendorSelection);
$('#vendor-history').ontoggle=async event=>{
  const revision=++vendorRevision;
  if(!event.target.open||!can('finance.read'))return;
  const rows=$('#vendor-entries');
  rows.textContent='Loading payments…';
  try{
    const payments=await api('/api/finance/vendors?payee='+encodeURIComponent(payeeField.value.trim()));
    if(revision!==vendorRevision)return;
    const total=payments.reduce((sum,item)=>sum+item.amount_paise,0);
    if(!Number.isSafeInteger(total))throw new Error('Payment total exceeds the supported range.');
    rows.replaceChildren(label('p',payments.length+' recorded · Total paid '+money(total)));
    for(const entry of payments){
      const row=label('div',undefined,'expense-entry');
      const info=label('div',undefined,'expense-entry-details');
      info.append(label('span',entry.business_date+' · '+entry.method.toUpperCase()),
        label('small',[entry.department,entry.category,entry.note].filter(Boolean).join(' · ')));
      row.append(label('strong',money(entry.amount_paise)),info,voucherButton(entry));
      rows.append(row);
    }
  }catch(error){if(revision===vendorRevision)rows.textContent=error.message;}
};
let expenseListRequest=0;
async function renderExpenseList(){
  const request=++expenseListRequest;
  if(!can('finance.read'))return;
  const date=$('#expense-form').elements.namedItem('business_date').value;
  const list=$('#expense-list');list.replaceChildren();
  if(!date)return;
  try{
    const entries=await api('/api/finance/expenses?date='+encodeURIComponent(date));
    if(request!==expenseListRequest)return;
    if(!entries.length){list.append(label('p','No expenses for this business date.','muted'));return;}
    for(const entry of entries){
      const row=label('div',undefined,'expense-entry');
      row.append(label('strong',money(entry.amount_paise)));
      const detail=label('div',undefined,'expense-entry-details');
      detail.append(label('span',entry.department+' · '+entry.category+' · '+entry.method),
        label('small',['Payee: '+(entry.payee||'not recorded'),'Recorded by: '+entry.actor_username].join(' · ')));
      row.append(detail,voucherButton(entry));list.append(row);
    }
  }catch(error){if(request!==expenseListRequest)return;list.append(label('p','Expense history unavailable: '+error.message,'muted'));}
}
// Persist only the opaque request reference, scoped to the current operator.
// Do not store payee, note, amount or date in browser storage.
const expenseForm=$('#expense-form');
let expenseBusy=false;
function opaqueIntentKey(kind,permission,scope=''){
  if(!currentUser||!can(permission))throw new Error('Transaction access required');
  return 'fortledger.'+kind+'.pending.'+currentUser.id+(scope?'.'+scope:'');
}
function expenseIntentKey(){return opaqueIntentKey('expense','finance.write');}
function retainOpaqueIntent(key){
  const request_id=crypto.randomUUID();
  localStorage.setItem(key,request_id);
  if(localStorage.getItem(key)!==request_id)throw new Error('Could not retain request; nothing submitted');
  return request_id;
}
function acknowledgeOpaqueIntent(key,request_id){
  if(localStorage.getItem(key)===request_id)localStorage.removeItem(key);
}
async function withOpaqueIntent(key,run,{readOnly=false}={}){
  // Web Locks serialize same-origin tabs where available; the immutable
  // request ID remains the authoritative server-side replay guard.
  if(!navigator.locks&&readOnly)return run();
  if(!navigator.locks)throw new Error('Use a current supported browser over the hotel’s secure address before saving this entry. No new entry was submitted.');
  return navigator.locks.request(key,run);
}
function updateExpenseRecovery(){
  if(!can('finance.write')){$('#expense-recover').hidden=true;return;}
  try{$('#expense-recover').hidden=!localStorage.getItem(expenseIntentKey());}
  catch{$('#expense-recover').hidden=true;}
}
function draftPaise(amount){
  if(typeof amount!=='string'||!/^\d+(?:\.\d{1,2})?$/.test(amount.trim()))return null;
  const [whole,dec='']=amount.trim().split('.');
  const paise=BigInt(whole)*100n+BigInt(dec.padEnd(2,'0'));
  return paise<=BigInt(Number.MAX_SAFE_INTEGER)?Number(paise):null;
}
function distinctExpenseDraft(values,saved){
  if(!values||![values.amount,values.payee,values.note].some(v=>String(v||'').trim()))return false;
  return draftPaise(values.amount)!==saved.amount_paise||
    values.business_date!==saved.business_date||values.category!==saved.category||
    (values.department||'unassigned')!==saved.department||values.method!==saved.method||
    String(values.payee||'').trim()!==saved.payee||String(values.note||'').trim()!==saved.note;
}
async function completeExpense(saved,key,request_id,recovered,draft=null){
  // Only remove this specific intent; another operator/tab may be using the app.
  acknowledgeOpaqueIntent(key,request_id);
  updateExpenseRecovery();
  const keepDraft=recovered&&distinctExpenseDraft(draft,saved);
  if(!keepDraft){
    expenseForm.elements.namedItem('amount').value='';
    payeeField.value='';
    expenseForm.elements.namedItem('note').value='';
  }
  updateVendorSelection();void refreshVendorNames();
  $('#expense-message').replaceChildren(
    recovered?'Previous expense recovered: '+money(saved.amount_paise)+' on '+saved.business_date+
      ' via '+saved.method.toUpperCase()+(saved.payee?' · '+saved.payee:'')+'. No new expense recorded. '+(keepDraft?'Your current draft was retained. Review and submit it separately. ':''):'Expense saved. ',
    voucherButton(saved));
  await Promise.all([renderCollections(),renderExpenseList(),renderDailyClose()]);
}
async function expenseAction(values){
  if(expenseBusy||!can('finance.write'))return;
  expenseBusy=true;
  const draft=values||Object.fromEntries(new FormData(expenseForm));
  const fields=[...expenseForm.elements],recover=$('#expense-recover'),message=$('#expense-message');
  const oldDisabled=fields.map(f=>f.disabled);
  fields.forEach(f=>f.disabled=true);recover.disabled=true;
  try{
    const actorId=currentUser.id,key=expenseIntentKey();
    const run=async()=>{
      let request_id=localStorage.getItem(key);
      if(request_id){
        const prior=await api('/api/finance/expenses/request/'+encodeURIComponent(request_id));
        if(prior.expense){
          await completeExpense(prior.expense,key,request_id,true,draft);
          return;
        }
        if(!values){
          message.textContent='No saved expense found for the pending reference. Review the actual payment, enter its details and submit against the same reference.';
          return;
        }
        // A lookup can precede a delayed original write. Never create a new
        // identity here: server replay or mismatch must resolve the old one.
      }else if(!values)return;
      const dateReview=await api('/api/finance/desk',{cache:'no-store'});
      const reviewed_host_date=dateReview.report?.business_date;
      if(!/^\d{4}-\d{2}-\d{2}$/.test(reviewed_host_date||''))
        throw new Error('Hotel business date unavailable; no new expense submitted');
      const acknowledge_other_date=values.business_date!==reviewed_host_date;
      if(request_id||acknowledge_other_date){
        const recovery=request_id?'No saved expense was found. Reuse that reference. ':'';
        const warning=acknowledge_other_date?'Selected date '+values.business_date+' differs from hotel today '+reviewed_host_date+'. ':'';
        if(!confirm(recovery+warning+'Confirm money actually went out on '+values.business_date+' and record this expense?'))return;
      }
      const recovering=Boolean(request_id);
      if(!request_id)request_id=retainOpaqueIntent(key);
      const post=reviewed_voucher_id=>api('/api/finance/expenses',{method:'POST',body:JSON.stringify({
        ...values,request_id,reviewed_host_date,acknowledge_other_date,expected_actor_id:actorId,reviewed_voucher_id
      })});
      let saved;
      try{saved=await post();}
      catch(error){
        if(error.code!=='REVIEW_VENDOR_PAYMENT'||!Number.isSafeInteger(error.voucher?.id))throw error;
        const voucher=error.voucher;
        const ref=voucherNumber({...voucher,business_date:values.business_date});
        if(!confirm(ref+' already records '+money(draftPaise(values.amount))+' to '+values.payee+
          ' on '+values.business_date+' ('+voucher.department+', '+voucher.method.toUpperCase()+').\n'+
          'Record another payment only if money went out twice. Was this a separate payment?')){
          if(!recovering)acknowledgeOpaqueIntent(key,request_id);
          message.textContent='No new entry submitted. Check '+ref+' in the cashbook.';
          return;
        }
        try{saved=await post(voucher.id);}
        catch(changed){
          if(changed.code!=='REVIEW_VENDOR_PAYMENT')throw changed;
          if(!recovering)acknowledgeOpaqueIntent(key,request_id);
          message.textContent='Another voucher was added. Check the updated cashbook before saving again.';
          await renderCollections();
          return;
        }
      }
      await completeExpense(saved,key,request_id,Boolean(saved.already_recorded));
    };
    // Serialize receipt recovery across tabs of this browser where Web Locks
    // are supported. The server enforces immutable request identity on retry.
    await withOpaqueIntent(key,run,{readOnly:!values});
  }catch(error){message.textContent='Expense outcome not confirmed. '+error.message+' Check pending expense before retrying.';}
  finally{
    expenseBusy=false;fields.forEach((f,i)=>f.disabled=oldDisabled[i]);recover.disabled=false;
    updateExpenseRecovery();
  }
}
expenseForm.onsubmit=event=>{
  event.preventDefault();
  return expenseAction(Object.fromEntries(new FormData(expenseForm)));
};
$('#expense-recover').onclick=()=>expenseAction(null);
expenseForm.oninput=()=>{if(!expenseBusy)$('#expense-message').replaceChildren();updateExpenseRecovery();};
window.addEventListener('storage',event=>{if(event.key?.startsWith('fortledger.expense.pending.'))updateExpenseRecovery();});
$('#expense-form').elements.namedItem('business_date').onchange=renderExpenseList;
let closingPreparationRevision=0,closingReport=null,lastClosingReview='';
let closingSaveBusy=false,closingAvailableDay='';
function clearClosingPreparation(text=''){
  closingPreparationRevision++;
  closingReport=null;
  $('#daily-close-preparation-status').textContent=text;
  $('#daily-close-preparation-items').replaceChildren();
  showCashDifference();
}
function showCashDifference(){
  const form=$('#daily-close-form'),fields=form.elements,output=$('#daily-close-difference');
  output.hidden=true;output.textContent='';
  // The status read, ledger review and outstanding write are independent.
  // A concurrent workspace refresh must never reopen a pending close.
  const available=!closingSaveBusy&&closingAvailableDay===deskClosingDate.value&&
    Boolean(closingReport&&closingReport.business_date===deskClosingDate.value)&&$('#home-closing').open;
  form.querySelector('[type=submit]').disabled=!available;
  if(!available)return false;
  const opening=draftPaise(fields.opening_cash.value),counted=draftPaise(fields.counted_cash.value);
  if(opening===null||counted===null)return false;
  const cash=closingReport.by_method.cash;
  const expected=opening+(cash.net_collected_paise-cash.expense_paise);
  const difference=counted-expected;
  if(!Number.isSafeInteger(expected)||!Number.isSafeInteger(difference))return false;
  const result=difference===0?'Cash matches':(difference<0?'Short ':'Over ')+money(Math.abs(difference));
  output.textContent='Expected '+money(expected)+' · Counted '+money(counted)+' · '+result;
  output.hidden=false;
  return true;
}
async function renderDailyClosePreparation(snapshot,{duringSave=false}={}){
  if((closingSaveBusy&&!duringSave)||!can('finance.read')||!$('#home-closing').open)return;
  const form=$('#daily-close-form');
  const day=deskClosingDate.value;
  if(!day){clearClosingPreparation('Choose a business date.');return;}
  clearClosingPreparation('Checking current recorded collections for '+day+'…');
  const version=closingPreparationRevision;
  const status=$('#daily-close-preparation-status');
  const area=$('#daily-close-preparation-items');
  try{
    // Read existing daily ledger, not a parallel financial event stream.
    const report=snapshot||await api('/api/finance/daily?date='+encodeURIComponent(day),{cache:'no-store'});
    if(version!==closingPreparationRevision||!$('#home-closing').open||
       form.elements.namedItem('business_date').value!==day)return;
    if(report.business_date!==day)throw new Error('Ledger date differs from closing date.');
    const preview=prepareDailyClosing(report);
    const currentReview=JSON.stringify([day,report.by_method]);
    if(lastClosingReview!==currentReview){
      form.elements.acknowledge_discrepancy.checked=false;
      form.elements.acknowledge_unrecorded.checked=false;
      lastClosingReview=currentReview;
    }
    const table=label('table',undefined,'daily-close-preview-table');
    const head=label('thead'),headers=label('tr');
    for(const heading of ['Method','Accommodation','Restaurant','Refunds','Expenses','Net received'])
      headers.append(label('th',heading));
    head.append(headers);table.append(head);
    const body=label('tbody');
    for(const item of preview.methods){
      const row=label('tr');
      row.append(label('th',item.method.toUpperCase()),
        label('td',money(item.hotel_paise)),
        label('td',money(item.restaurant_paise)),
        label('td',money(item.refund_paise)),
        label('td',money(item.expense_paise)),
        label('td',money(item.net_collected_paise)));
      body.append(row);
    }
    table.append(body);area.append(table);
    area.append(label('p','Total recorded receipts: '+money(report.net_collections_paise)+
      ' · Recorded expenses: '+money(report.expenses_paid_paise)+
      ' · Net across all methods: '+money(report.net_cash_movement_paise),'muted'));
    area.append(label('p','Cash method movement after recorded expenses: '+
      money(preview.cash_net_movement_paise)+
      ' (opening float and physical counted cash are not included).','muted'));
    if(preview.warnings.length){
      const problems=label('ul',undefined,'daily-close-preparation-warnings');
      for(const issue of preview.warnings)problems.append(label('li',issue));
      area.append(problems);
    }
    closingReport=report;
    showCashDifference();
    status.textContent=preview.disclaimer+' Ledger for '+day+'.';
  }catch(error){
    if(version!==closingPreparationRevision)return;
    status.textContent='Closing preparation unavailable: '+error.message+
      '. Review the original ledger before closing; no values were changed.';
  }
}
$('#home-closing').addEventListener('toggle',()=>{
  if($('#home-closing').open){void renderDailyClose();void renderDailyClosePreparation();}
  else clearClosingPreparation();
});
let dailyCloseRevision=0;
async function renderDailyClose({duringSave=false}={}){
  if(closingSaveBusy&&!duringSave)return;
  const revision=++dailyCloseRevision;
  if(!can('finance.read'))return;
  const form=$('#daily-close-form');
  const day=form.elements.namedItem('business_date').value;
  const summary=$('#daily-close-summary');
  summary.replaceChildren();summary.classList.remove('close-stale');summary.setAttribute('role','status');closingAvailableDay='';
  showCashDifference();
  if(!day)return;
  try{
    const close=await api('/api/finance/closing?date='+encodeURIComponent(day),{cache:'no-store'});
    if(revision!==dailyCloseRevision||form.elements.namedItem('business_date').value!==day)return;
    const text=close.stale?
      'WARNING: Ledger changed after this close; owner must review new transactions.':
      'Closing recorded and source values match the current ledger.';
    summary.classList.toggle('close-stale',Boolean(close.stale));
    summary.setAttribute('role',close.stale?'alert':'status');
    summary.append(label('strong',text),label('p',
      'Expected cash '+money(close.expected_cash_paise)+
      ' · Counted '+money(close.counted_cash_paise)+
      ' · Difference '+money(close.discrepancy_paise)+
      ' · By '+close.actor_username));
    summary.append(label('p','This is a recorded cash snapshot, not verified bank reconciliation.','muted'));
    if(close.stale){
      summary.append(label('p','Review: '+close.review.status+
        (close.review.reviewer?' · Last reviewed by '+close.review.reviewer:'')+
        (close.review.reason?' · '+close.review.reason:''),'muted'));
      if(can('finance.write')){
        for(const [disposition,text] of [['acknowledged','Acknowledge reviewed change'],
          ['investigate','Flag for investigation']]){
          const reviewButton=label('button',text,'secondary');
          reviewButton.type='button';
          reviewButton.onclick=async()=>{
            const reason=prompt('Provide a reason for '+disposition+' (at least 10 characters):');
            if(reason===null)return;
            if(reason.trim().length<10){alert('Provide a meaningful review reason.');return;}
            if(!confirm('Record immutable review of the changed close for '+day+
              '? This does not change the original closing or money ledger.'))return;
            reviewButton.disabled=true;
            try{
              await api('/api/finance/closing/review',{method:'POST',body:JSON.stringify({
                business_date:day,disposition,reason:reason.trim()
              })});
              await load();
              await renderDailyClose();
            }catch(error){
              $('#daily-close-message').textContent=error.message;
              reviewButton.disabled=false;
            }
          };
          summary.append(reviewButton);
        }
      }
    }
    showCashDifference();
  }catch(error){
    if(revision!==dailyCloseRevision||form.elements.namedItem('business_date').value!==day)return;
    if(/No closing recorded/.test(error.message)){
      summary.append(label('p','No close recorded for this date.','muted'));
      closingAvailableDay=day;
      showCashDifference();
    }else summary.append(label('p',error.message,'muted'));
  }
}
$('#daily-close-form').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget,message=$('#daily-close-message'),
    button=form.querySelector('[type=submit]');
  if(closingSaveBusy||button.disabled)return;
  if(!showCashDifference()){
    message.textContent='Check the date and cash amounts, then review the refreshed ledger.';
    void renderDailyClosePreparation();return;
  }
  if(!confirm('Record final day closing? '+deskClosingDate.value+'\n'+$('#daily-close-difference').textContent+
    '\nExisting closing entries cannot be edited or silently overwritten.'))return;
  const input=Object.fromEntries(new FormData(form));
  const request_id=form.dataset.pendingRequestId||crypto.randomUUID();
  form.dataset.pendingRequestId=request_id;
  input.request_id=request_id;
  input.reviewed_methods=closingReport.by_method;
  input.acknowledge_discrepancy=form.elements.namedItem('acknowledge_discrepancy').checked;
  input.acknowledge_unrecorded=form.elements.namedItem('acknowledge_unrecorded').checked;
  closingSaveBusy=true;showCashDifference();message.textContent='';
  const fields=Array.from(form.elements).filter(field=>field.name&&!field.disabled);
  fields.forEach(field=>field.disabled=true);
  try{
    await api('/api/finance/closing',{method:'POST',body:JSON.stringify(input)});
    delete form.dataset.pendingRequestId;
    message.textContent='Day closing recorded. Verify cash and electronic payments against actual records.';
    await renderDailyClose({duringSave:true});
  }catch(error){
    message.textContent=error.message;
    await Promise.all([renderDailyClose({duringSave:true}),renderDailyClosePreparation(undefined,{duringSave:true})]);
  }finally{
    fields.forEach(field=>field.disabled=false);
    closingSaveBusy=false;showCashDifference();
  }
};
$('#daily-close-form').oninput=event=>{
  const form=event.currentTarget;
  delete form.dataset.pendingRequestId;
  if(['business_date','opening_cash','counted_cash'].includes(event.target.name))
    form.elements.acknowledge_discrepancy.checked=false;
  if(event.target===deskClosingDate){
    form.elements.acknowledge_unrecorded.checked=false;
    clearClosingPreparation();
  }else showCashDifference();
};
deskClosingDate.onchange=()=>{
  deskClosingDate.dataset.dateChoice='operator';
  void renderDailyClose();
  if($('#home-closing').open)void renderDailyClosePreparation();
};
// Multiple refreshes can overlap with a saved booking/room update. Only the
// latest complete response is allowed to replace the displayed hotel ledger.
let workspaceLoadRevision=0;
async function load(){
  const revision=++workspaceLoadRevision;
  const operator=await api('/api/me');
  const allowed=permission=>Boolean(operator&&(operator.permissions.includes('*')||operator.permissions.includes(permission)));
  const snapshot=await Promise.all([
    allowed('rooms.read')?api('/api/rooms'):Promise.resolve([]),
    allowed('bookings.read')?api('/api/bookings'):allowed('restaurant.read')?api('/api/restaurant/checked-in'):Promise.resolve([]),
    allowed('invoices.read')?api('/api/invoices'):Promise.resolve([]),
    allowed('settings.read')?api('/api/settings/business'):Promise.resolve(null),
    allowed('restaurant.read')?api('/api/restaurant/menu'):Promise.resolve([]),
    allowed('restaurant.read')?api('/api/restaurant/bills'):Promise.resolve([]),
    allowed('restaurant.read')?api('/api/restaurant/tables'):Promise.resolve([]),
    allowed('maintenance.read')?api('/api/maintenance'):Promise.resolve([]),
    allowed('guests.read')?api('/api/guests'):Promise.resolve([]),
    allowed('system.health.read')?api('/api/system/backup-status'):Promise.resolve(null),
    allowed('finance.read')?api('/api/finance/closing/attention'):Promise.resolve([])
  ]);
  if(revision!==workspaceLoadRevision)return false;
  currentUser=operator;
  updateExpenseRecovery();
  updateBillRecovery();
  $('#gst-readiness').hidden=!['owner','manager'].includes(currentUser?.role)||!can('tax.review');
  $('#accountant-readiness').hidden=currentUser?.role!=='owner';
  $('#historical-invoice-originals').hidden=currentUser?.role!=='owner';
  [rooms,bookings,invoices,businessSettings,menu,restaurantBills,restaurantTables,maintenanceIssues,guests,backupStatus,closeAttention]=snapshot;
  renderMenu();refreshRestaurantGuestPicker();renderRestaurantTablePicker();renderCart();renderRestaurantHistory();
  if(businessSettings){
    for(const [key,value] of Object.entries(businessSettings)){
      const field=$('#business-form').elements.namedItem(key);if(field)field.value=value;
    }
  }
  if(can('bookings.read')){renderBookings();renderCalendar();}
  if(can('rooms.read')){renderRooms();renderMaintenance();}
  if(can('guests.read')){renderGuests();refreshGuestPicker();}
  if(can('invoices.read'))renderInvoices();
  if(can('settings.read'))await refreshHotelLogo();
  $('#backup-button').hidden=!can('settings.admin');
  $('#save-restaurant-bill').hidden=!can('restaurant.pos')||!isRestaurantCashier();
  $('#restaurant-reconciliation-section').hidden=!can('finance.read');
  $('#restaurant-correction-inbox').hidden=!can('restaurant.correction.preview');
  $('#menu-import-section').hidden=!can('menu.manage');
  $('#restaurant-table-management').hidden=!can('menu.manage');
  $('#restaurant-jump-menu').hidden=false;
  $('#import-menu').hidden=!can('menu.manage');
  $('#preview-menu').hidden=!can('menu.manage');
  $('#staff-admin').hidden=currentUser.role!=='owner';
  $('#update-center').hidden=!can('system.update');
  const localUpdateHost=isLocalUpdateHost();
  $('#update-center-check').disabled=!localUpdateHost;
  $('#update-center-lan-note').hidden=localUpdateHost;
  if(!localUpdateHost)$('#update-center-state').textContent='Open the local Update Center on the hotel PC.';
  $('#backup-center').hidden=!can('system.update');
  $('#release-status-panel').hidden=currentUser.role!=='owner'||!can('system.update')||
    !['127.0.0.1','localhost'].includes(window.location.hostname);
  // Off-device encrypted backup preparation is deliberately a local owner
  // operation; never offer it to staff phones or private-LAN sessions.
  $('#backup-upgrade-preparation').hidden=!can('system.update')||
    currentUser.role!=='owner'||!['127.0.0.1','localhost'].includes(window.location.hostname);
  refreshOwnerUpdateNotice();
  $('#guest-create').hidden=!can('guests.write');
  const settingsSave=$('#business-form').querySelector('[type=submit]');
  if(settingsSave)settingsSave.disabled=!can('settings.admin');
  await renderProfile();
  renderDashboard();
  await renderCollections();
  if(can('finance.read')){await renderExpenseList();await renderDailyClose();}
  $('#invoice-empty-action').hidden=Boolean(invoices.length)||!can('bookings.read');
  if(!menu.length&&can('menu.manage')){
    $('#menu-import-section').open=true;
    $('#bundled-menu-section').open=true;
  }
  applyWorkspaceView();
  return true;
}
// Only present document types available to this staff role.
function configureBillingRegisterRole(){
  $('#billing-register-kind').querySelector('option[value=historical_original]').disabled=currentUser?.role!=='owner';
  $('#billing-register-kind').querySelector('option[value=restaurant_receipt]').disabled=
    !['owner','manager'].includes(currentUser?.role);
}
function renderInvoices(){
  configureBillingRegisterRole();
  const picker=$('#invoice-booking-select');picker.replaceChildren();
  const first=label('option','Select a reservation');first.value='';picker.append(first);
  const available=bookings.filter(b=>b.status!=='cancelled'&&!invoices.some(i=>i.booking_id===b.id));
  for(const booking of available){
    const option=label('option','#'+booking.id+' · '+booking.guest_name+' · '+booking.checkin);
    option.value=String(booking.id);picker.append(option);
  }
  $('#invoice-create-proforma').disabled=!can('invoices.write')||!available.length;
  $('#direct-proforma').disabled=!can('invoices.write');
  void loadDrafts();
  $('#invoice-new-booking').disabled=!can('bookings.write')||!can('invoices.write');
  const list=$('#invoice-list');list.replaceChildren();
  if(!invoices.length)list.append(label('p','No proformas yet. Create one above without leaving Invoices.','muted'));
  for(const inv of invoices){
    const row=label('div',undefined,'invoice-row');
    const name=label('div');name.append(label('strong',inv.number),label('small',inv.snapshot.guest_name+' · '+inv.snapshot.issued_on));
    const sum=label('strong',money(inv.snapshot.total_paise));
    const link=label('a','Download PDF','secondary');link.href='/api/invoices/'+inv.id+'/pdf';link.setAttribute('download','');
    const taxDraft=label('button','Tax draft','secondary');taxDraft.onclick=()=>openTaxDraft(inv);
    row.append(name,sum,link,taxDraft);list.append(row);
  }
  void loadBillingRegister();
}
// One durable review case per completed physical checkout; no issued PDF.
let checkoutCasesOffset=0,checkoutCasesQuery='';
async function loadCheckoutCases(reset=true){
  if(!can('invoices.read'))return;
  const query=$('#checkout-case-search').value.trim();
  if(reset||query!==checkoutCasesQuery){
    checkoutCasesOffset=0;checkoutCasesQuery=query;
    $('#checkout-case-list').replaceChildren();
  }
  const more=$('#checkout-case-more');more.disabled=true;
  try{
    const result=await api('/api/checkout-document-cases?q='+
      encodeURIComponent(checkoutCasesQuery)+'&offset='+checkoutCasesOffset);
    const list=$('#checkout-case-list');
    if(!checkoutCasesOffset&&!result.items.length)
      list.append(label('p','No saved checkout cases match this search. New cases appear here after guest checkout.','muted'));
    for(const entry of result.items){
      const row=label('div',undefined,'checkout-case-row');
      const preflight=entry.snapshot?.preflight;
      const frozenTotals=preflight?.totals;
      const detail=label('div');
      detail.append(label('strong','Review #'+entry.id+' · Booking #'+entry.booking_id+' · '+entry.guest_name),
        label('small','Checkout '+entry.hotel_business_date+
          ' · '+(entry.review_status||'held_for_review').replaceAll('_',' ')+
          ' · not legally issued · saved '+entry.created_at+' UTC'));
      if(preflight?.booking_id===entry.booking_id&&[frozenTotals?.charges_paise,frozenTotals?.operator_recorded_paise,
        frozenTotals?.due_paise].every(Number.isSafeInteger))
        detail.append(label('p','At checkout: recorded charges '+money(frozenTotals.charges_paise)+
          ' · received (operator-recorded) '+money(frozenTotals.operator_recorded_paise)+
          ' · still due '+money(frozenTotals.due_paise)+' · legal issuance blocked'));
      else detail.append(label('p','Source reconciliation unavailable; manual folio inspection required.','muted'));
      const compare=label('button','Compare current balances','secondary');
      compare.type='button';
      const comparison=label('div',undefined,'muted');
      comparison.setAttribute('role','status');
      compare.onclick=async()=>{
        compare.disabled=true;comparison.textContent='Checking current folio…';
        try{
          const current=await api('/api/bookings/'+entry.booking_id+'/checkout-invoice-preflight');
          if(current?.booking_id!==entry.booking_id||![current.totals?.charges_paise,
            current.totals?.operator_recorded_paise,current.totals?.due_paise].every(Number.isSafeInteger))
            throw new Error('Current figures could not be verified. Inspect the guest folio.');
          const result=compareCheckoutBalances(preflight,current);
          comparison.replaceChildren();
          comparison.append(label('p','Now: charges '+money(current.totals.charges_paise)+
            ' · operator-recorded payments '+money(current.totals.operator_recorded_paise)+
            ' · outstanding '+money(current.totals.due_paise)));
          if(result.state==='unavailable')comparison.append(label('p',
            'Original figures cannot be compared. Inspect source evidence manually.'));
          else if(result.state==='unchanged')comparison.append(label('p',
            'Compared amounts and room bill settlements match the checkout snapshot. Other evidence still requires review.'));
          else{
            comparison.append(label('p','Changes since checkout:'));
            const list=label('ul');
            for(const change of result.changes)list.append(label('li',change.label+': '+
              money(change.before)+' → '+money(change.after)));
            if(result.room_bills_changed)list.append(label('li','Linked room bills or their settlement details changed.'));
            comparison.append(list);
          }
          comparison.append(label('small','Read-only comparison. No payment, invoice or statutory approval was recorded.'));
        }catch(error){comparison.textContent='Current folio unavailable: '+error.message;}
        finally{compare.disabled=false;}
      };
      detail.append(compare,comparison);
      const booking=bookings.find(b=>b.id===entry.booking_id);
      const action=label('button','View live guest folio','secondary');
      action.disabled=!booking;
      action.onclick=()=>{if(booking)void showFolio(booking);};
      if(['owner','manager'].includes(currentUser?.role)){
        const actions=label('div',undefined,'checkout-case-review-actions');
        const choice=label('select');
        choice.setAttribute('aria-label','Review action for checkout case '+entry.id);
        for(const [value,text] of [['needs_source_review','Needs source review'],
          ['reviewed_for_accountant','Source reviewed — send to accountant']]){
          const option=label('option',text);option.value=value;choice.append(option);
        }
        const note=label('textarea');
        note.rows=2;note.maxLength=300;
        note.setAttribute('aria-label','Review note for checkout case '+entry.id);
        note.placeholder='Reason / source evidence checked (at least 10 characters)';
        const checkedLabel=label('label');
        const checked=label('input');checked.type='checkbox';
        checkedLabel.append(checked,document.createTextNode(' I inspected the original source evidence'));
        const save=label('button','Save nonstatutory review','secondary');
        save.type='button';
        const status=label('p','','muted');status.setAttribute('role','status');
        save.onclick=async()=>{
          if(note.value.trim().length<10){status.textContent='Enter a review note of at least 10 characters.';note.focus();return;}
          if(choice.value==='reviewed_for_accountant'&&!checked.checked){
            status.textContent='Source evidence confirmation required.';checked.focus();return;
          }
          const requestId=save.dataset.requestId||(save.dataset.requestId=crypto.randomUUID());
          save.disabled=true;
          try{
            await api('/api/checkout-document-cases/'+entry.id+'/reviews',{method:'POST',
              body:JSON.stringify({request_id:requestId,status:choice.value,note:note.value.trim(),
                source_evidence_checked:checked.checked})});
            status.textContent='Review recorded; legal GST invoice remains blocked.';
            save.dataset.requestId='';
            await loadCheckoutCases();
          }catch(error){
            status.textContent='Review not confirmed: '+error.message+
              '. Retain the same details and retry without a new request ID.';
          }finally{save.disabled=false;}
        };
        actions.append(choice,note,checkedLabel,save,status);detail.append(actions);
      }
      row.append(detail,action);
      list.append(row);
    }
    checkoutCasesOffset+=result.items.length;
    more.hidden=checkoutCasesOffset>=result.total;
    more.textContent='Show more review cases ('+(result.total-checkoutCasesOffset)+' left)';
  }catch(error){
    $('#checkout-case-list').append(label('p','Checkout review register unavailable: '+error.message,'error'));
    more.hidden=true;
  }finally{more.disabled=false;}
}
$('#checkout-document-cases').addEventListener('toggle',event=>{
  if(event.target.open&&can('invoices.read'))void loadCheckoutCases();
});
$('#checkout-case-refresh').onclick=()=>loadCheckoutCases();
$('#checkout-case-more').onclick=()=>loadCheckoutCases(false);
$('#checkout-case-search').addEventListener('keydown',event=>{
  if(event.key==='Enter'){event.preventDefault();void loadCheckoutCases();}
});

// Owner-only read-only accountant exceptions. Never total document representations.
async function refreshAccountantReadiness(){
  if(currentUser?.role!=='owner')return;
  const target=$('#accountant-readiness-results'),button=$('#accountant-readiness-refresh');
  button.disabled=true;target.textContent='Inspecting saved review records…';
  try{
    const data=await api('/api/accountant/readiness');
    const c=data.counts;
    target.replaceChildren();
    target.append(label('p',c.missing_historical_identifiers+
      ' historical PDF(s) need identification · '+c.possible_historical_collisions+
      ' possible number collisions · '+c.checkout_review_cases+' checkout case(s) · '+
      c.restaurant_corrections_pending+' restaurant correction(s) pending.','muted'));
    for(const issue of data.issues){
      const row=label('div',undefined,'billing-register-row');
      const summary=label('div');
      summary.append(label('strong',issue.code.replaceAll('_',' ')),
        label('small',issue.source+(issue.source_id?' #'+issue.source_id:'')+
          (issue.date_value?' · '+issue.date_value+' ('+issue.date_semantics.replaceAll('_',' ')+')':'')),
        label('p',issue.next_action,'muted'));
      row.append(summary);target.append(row);
    }
    if(data.truncated)target.append(label('p','Showing the first '+data.issues.length+
      ' exceptions; review the full source registers.','muted'));
    target.append(label('p','Review only. No legal tax invoices, credit notes, returns or bank verification are created.','muted'));
  }catch(error){target.textContent='Cannot inspect accountant readiness: '+error.message;}
  finally{button.disabled=false;}
}
$('#accountant-readiness').addEventListener('toggle',event=>{
  if(event.target.open)void refreshAccountantReadiness();
});
$('#accountant-readiness-refresh').onclick=refreshAccountantReadiness;

// Historical online-generator originals. The browser sees local PDFs only
// after the owner selects them. The server never browses arbitrary directories.
const MAX_ORIGINAL_PDF=8*1024*1024;
let externalOriginalOffset=0,externalOriginalQuery='',externalOriginalBusy=false;
function selectedOriginals(){
  return Array.from($('#external-doc-files').files||[]);
}
$('#external-doc-files').addEventListener('change',()=>{
  const files=selectedOriginals();
  const bytes=files.reduce((sum,file)=>sum+file.size,0);
  const invalid=files.filter(file=>file.size<64||file.size>MAX_ORIGINAL_PDF||
    !file.name.toLowerCase().endsWith('.pdf'));
  $('#external-doc-selection').textContent=files.length?
    files.length+' PDF file(s) selected · '+(bytes/1048576).toFixed(1)+
      ' MiB · '+(invalid.length?invalid.length+' invalid or oversized file(s) — choose PDF files under 8 MiB':
      'nothing copied yet; original folder remains unchanged'):
    'No files selected. Nothing has been copied.';
  $('#external-doc-import').disabled=!files.length||Boolean(invalid.length)||externalOriginalBusy;
});
// One owner-entered claim per request. Every subsequent correction is a new
// immutable history row, not a rewrite of the external original PDF.
function historicalPdfIdentificationPanel(item){
  const details=label('details',undefined,'external-original-identification');
  details.append(label('summary',item.identification?.latest?
    'Review / correct reported number and date':'Record printed number and date'));
  const current=item.identification?.latest;
  const form=label('form',undefined,'external-original-identification-form');
  const numberLabel=label('label','Invoice number printed on PDF');
  const numberInput=label('input');numberInput.type='text';numberInput.maxLength=64;
  numberInput.required=true;numberInput.placeholder='e.g. invoice-123';
  numberInput.value=current?.reported_invoice_number||'';
  numberLabel.append(numberInput);
  const dateLabel=label('label','Issue date printed on PDF');
  const dateInput=label('input');dateInput.type='date';dateInput.required=true;
  dateInput.value=current?.reported_issue_date||'';
  dateLabel.append(dateInput);
  const bookingLabel=label('label','Booking # (optional, unverified association)');
  const bookingInput=label('input');bookingInput.type='number';
  bookingInput.min='1';bookingInput.max='999999999';bookingInput.step='1';
  bookingInput.placeholder='Leave empty if not known';
  bookingInput.value=current?.booking_candidate_id||'';
  bookingLabel.append(bookingInput);
  const noteLabel=label('label','Review / correction reason');
  const noteInput=label('textarea');noteInput.rows=2;noteInput.maxLength=300;
  noteInput.placeholder='Where you read this number/date, or why the prior entry needs correcting (10+ characters)';
  noteInput.required=true;noteLabel.append(noteInput);
  const submit=label('button',current?'Save corrected transcription':'Save reported details','secondary');
  submit.type='submit';
  const message=label('p',undefined,'muted');message.setAttribute('role','status');
  form.append(numberLabel,dateLabel,bookingLabel,noteLabel,submit,message);
  details.append(form);
  const history=label('div',undefined,'external-original-identification-history');
  details.append(history);
  let intent=null;
  const invalidate=()=>{intent=null;message.textContent='';};
  for(const field of [numberInput,dateInput,bookingInput,noteInput]){
    field.addEventListener('input',invalidate);
  }
  const showHistory=async()=>{
    history.replaceChildren(label('p','Loading saved transcription history…','muted'));
    try{
      const result=await api('/api/external-invoice-originals/'+item.id+'/identifications');
      history.replaceChildren();
      if(result.possible_duplicate_count)
        history.append(label('p','Review: '+result.possible_duplicate_count+
          ' other archived PDF(s) currently report this number in the same financial year. This may be a duplicate.','error'));
      if(!result.history.length)history.append(label('p','No details have been recorded for this original.','muted'));
      for(const entry of result.history){
        history.append(label('p','Entry #'+entry.id+' · '+entry.reported_invoice_number+
          ' · '+entry.reported_issue_date+' · FY '+entry.reported_financial_year+
          (entry.booking_candidate_id?' · possible booking #'+entry.booking_candidate_id:'')+
          ' · '+entry.actor_username+' · '+entry.created_at+' UTC. '+entry.note,'muted'));
      }
    }catch(error){history.replaceChildren(label('p','Cannot load history: '+error.message,'error'));}
  };
  details.addEventListener('toggle',()=>{if(details.open)void showHistory();});
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(!intent)intent={request_id:crypto.randomUUID(),
      invoice_number:numberInput.value,issue_date:dateInput.value,
      booking_id:bookingInput.value?Number(bookingInput.value):null,
      note:noteInput.value};
    submit.disabled=true;message.textContent='';
    try{
      let saved;
      try{
        saved=await api('/api/external-invoice-originals/'+item.id+'/identifications',
          {method:'POST',body:JSON.stringify(intent)});
      }catch(error){
        if(!(error instanceof TypeError))throw error;
        const found=await api('/api/external-invoice-originals/identifications/request/'+intent.request_id);
        if(!found.recorded)throw error;
        saved={...found.entry,already_recorded:true};
      }
      $('#external-ident-status').textContent='Archive #'+item.id+' transcription saved as entry #'+saved.id+
        '. This does not validate the GST invoice or reserve a legal invoice number.';
      if(saved.possible_duplicate_count)
        $('#external-ident-status').textContent+=' Warning: possible repeated FY invoice number on '+
          saved.possible_duplicate_count+' other archived PDF(s).';
      intent=null;
      await refreshExternalOriginals();
      await refreshHistoricalInvoiceInventory();
    }catch(error){
      message.textContent='Entry not confirmed: '+error.message+
        '. Retry without changing fields to keep the original request ID.';
    }finally{submit.disabled=false;}
  });
  return details;
}
async function refreshHistoricalInvoiceInventory(){
  if(currentUser?.role!=='owner')return;
  const status=$('#external-invoice-inventory-status');
  try{
    const data=await api('/api/external-invoice-originals/inventory');
    status.textContent=data.total_imported_originals+' archived PDF(s) · '+
      data.transcribed_originals+' with owner-entered number/date · '+
      data.missing_number_or_date+' pending identification · '+
      data.potential_duplicate_originals+' with possible duplicate FY number · '+
      data.possible_format_issues+' requiring serial-format review. '+
      'External folder completeness and GST validity remain UNVERIFIED.';
  }catch(error){status.textContent='Cannot check historical inventory: '+error.message;}
}
async function refreshExternalOriginals(reset=true){
  if(currentUser?.role!=='owner')return;
  const query=$('#external-doc-search').value.trim();
  if(reset||query!==externalOriginalQuery){
    externalOriginalOffset=0;externalOriginalQuery=query;
    $('#external-doc-list').replaceChildren();
  }
  const more=$('#external-doc-more');more.disabled=true;
  try{
    const data=await api('/api/external-invoice-originals?q='+
      encodeURIComponent(externalOriginalQuery)+'&offset='+externalOriginalOffset);
    const list=$('#external-doc-list');
    if(!externalOriginalOffset&&!data.items.length)
      list.append(label('p','No archived originals match this search. Choose PDFs above to make a verified local copy.','muted'));
    for(const documentEntry of data.items){
      const row=label('div',undefined,'external-original-row');
      const text=label('div');
      text.append(label('strong',documentEntry.original_filename),
        label('small','Archive #'+documentEntry.id+' · '+(documentEntry.size_bytes/1024).toFixed(0)+
          ' KiB · imported '+documentEntry.imported_at+' UTC · checksum '+documentEntry.sha256.slice(0,12)));
      const link=label('a','Download saved original','secondary');
      link.href='/api/external-invoice-originals/'+documentEntry.id+'/original';
      link.setAttribute('download',documentEntry.original_filename);
      const annotation=documentEntry.identification?.latest;
      if(annotation){
        text.append(label('small','Owner-reported (unverified): '+annotation.reported_invoice_number+
          ' · printed '+annotation.reported_issue_date+' · FY '+annotation.reported_financial_year+
          (annotation.booking_candidate_id?' · candidate booking #'+annotation.booking_candidate_id:'')));
        if(documentEntry.identification.possible_duplicate_count)
          text.append(label('small','Possible duplicate number in '+documentEntry.identification.possible_duplicate_count+
            ' other archived PDF(s) · accountant review needed'));
        if(annotation.length_over_16||annotation.possible_unpermitted_characters)
          text.append(label('small','Reported serial may not match GST Rule 46 formatting · review required'));
      }else text.append(label('small','Printed number/date not yet recorded · legal issuance remains blocked'));
      const controls=label('div',undefined,'external-original-actions');
      controls.append(link,historicalPdfIdentificationPanel(documentEntry));
      row.append(text,controls);list.append(row);
    }
    externalOriginalOffset+=data.items.length;
    more.hidden=externalOriginalOffset>=data.total;
    more.textContent='Show more originals ('+(data.total-externalOriginalOffset)+' left)';
  }catch(error){
    $('#external-doc-list').append(label('p','Archive search unavailable: '+error.message,'error'));
    more.hidden=true;
  }finally{more.disabled=false;}
}
$('#historical-invoice-originals').addEventListener('toggle',event=>{
  if(event.target.open&&currentUser?.role==='owner'){
    void refreshExternalOriginals();
    void refreshHistoricalInvoiceInventory();
  }
});
$('#external-doc-refresh').onclick=()=>refreshExternalOriginals();
$('#external-doc-search').addEventListener('keydown',event=>{
  if(event.key==='Enter'){event.preventDefault();void refreshExternalOriginals();}
});
$('#external-doc-more').onclick=()=>refreshExternalOriginals(false);
$('#external-doc-import').onclick=async()=>{
  if(currentUser?.role!=='owner'||externalOriginalBusy)return;
  const files=selectedOriginals();
  if(!files.length)return;
  if(!confirm('Copy '+files.length+' selected PDF original(s) into the protected local FortLedger SQLite archive?'+
      '\\nThe folder files will not change. No invoice number, GST document or email is issued.'))return;
  const button=$('#external-doc-import'),status=$('#external-doc-import-status');
  externalOriginalBusy=true;button.disabled=true;$('#external-doc-files').disabled=true;
  let imported=0,already=0,failed=0;
  try{
    for(const file of files){
      status.textContent='Importing '+(imported+already+failed+1)+' of '+files.length+
        ' — local original copy only…';
      try{
        const data=await file.arrayBuffer();
        if(data.byteLength<64||data.byteLength>MAX_ORIGINAL_PDF)
          throw new Error('PDF size must be 64 bytes to 8 MiB');
        let result;
        try{
          const response=await fetch('/api/external-invoice-originals/import',{
            method:'POST',credentials:'same-origin',
            headers:{'Content-Type':'application/pdf','X-FL-Original-Filename':encodeURIComponent(file.name)},
            body:data});
          let body;try{body=await response.json();}catch{}
          if(!response.ok)throw new Error(body?.error||'Original PDF was not imported');
          result=body;
        }catch(error){
          if(!(error instanceof TypeError))throw error;
          // If a response is lost after commit, ask the durable hash ledger
          // rather than treating an ambiguous network failure as a new upload.
          const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)))
            .map(value=>value.toString(16).padStart(2,'0')).join('');
          const lookup=await api('/api/external-invoice-originals/by-digest/'+digest);
          if(!lookup.recorded)throw error;
          result={...lookup.item,already_recorded:true};
        }
        if(result.already_recorded)already++;else imported++;
      }catch(error){
        failed++;
        // Do not include guest names, original PDF filenames or content in logs.
        status.textContent='Import paused after '+imported+' new, '+already+
          ' previously saved; '+failed+' file(s) need review. '+error.message+
          ' You may repeat the same selection safely; identical PDF bytes cannot duplicate.';
        break;
      }
    }
    if(!failed){
      status.textContent=imported+' new original(s) stored; '+already+
        ' duplicate(s) already preserved. No statutory invoice or email created.';
      $('#external-doc-files').value='';
    }
    await refreshExternalOriginals();
  }finally{
    externalOriginalBusy=false;$('#external-doc-files').disabled=false;
    $('#external-doc-files').dispatchEvent(new Event('change'));
  }
};
// Read-only permission-filtered register; never add invoice/receipt values together.
let billingRegisterState={query:'',kind:'all',from:'',to:'',booking:'',guest:'',company:'',number:'',status:'all'},billingRegisterOffset=0,
  billingRegisterRevision=0;
function billingFilters(){
  return {query:$('#billing-register-query').value.trim(),
    kind:$('#billing-register-kind').value,
    from:$('#billing-register-from').value,to:$('#billing-register-to').value,
    booking:$('#billing-register-booking').value.trim(),
    guest:$('#billing-register-guest').value.trim(),
    company:$('#billing-register-company').value.trim(),
    number:$('#billing-register-number').value.trim(),
    status:$('#billing-register-status').value};
}
async function loadBillingRegister(reset=true){
  if(!can('invoices.read'))return;
  const filters=billingFilters(),changed=JSON.stringify(filters)!==JSON.stringify(billingRegisterState);
  if(reset||changed){
    billingRegisterRevision++;billingRegisterState=filters;billingRegisterOffset=0;
    $('#billing-register-list').replaceChildren();
  }
  const version=billingRegisterRevision,button=$('#billing-register-search'),more=$('#billing-register-more');
  button.disabled=true;more.disabled=true;
  try{
    const params=new URLSearchParams({q:filters.query,kind:filters.kind,
      from:filters.from,to:filters.to,booking_id:filters.booking,
      guest:filters.guest,company:filters.company,number:filters.number,
      status:filters.status,offset:String(billingRegisterOffset)});
    const result=await api('/api/documents/register?'+params);
    if(version!==billingRegisterRevision)return;
    const list=$('#billing-register-list');
    if(!billingRegisterOffset&&!result.items.length)
      list.append(label('p','No matching documents for this role or search. Try another type or date range.','muted'));
    for(const entry of result.items){
      const row=label('div',undefined,'billing-register-row'),info=label('div');
      const kindText={
        proforma:'Proforma · not a tax invoice',
        checkout_case:'Checkout review · '+entry.document_status.replaceAll('_',' ')+' · not issued',
        restaurant_receipt:'Restaurant receipt · not a tax invoice',
        historical_original:'External original PDF · legal details unverified'
      }[entry.kind];
      info.append(label('strong',entry.title),
        label('small',kindText+' · recorded '+entry.created_at+' UTC'+
          (entry.booking_id?' · Booking #'+entry.booking_id:'')+
          (entry.guest_name?' · '+entry.guest_name:'')));
      if(entry.kind==='historical_original'&&entry.reported_ref)
        info.append(label('small','Owner-reported printed number (unverified): '+entry.reported_ref));
      const actions=label('div',undefined,'billing-register-actions');
      if(entry.kind==='checkout_case'){
        const booking=bookings.find(b=>b.id===entry.booking_id);
        const open=label('button','View live folio','secondary');
        open.disabled=!booking;open.onclick=()=>{if(booking)void showFolio(booking);};
        actions.append(open);
      }else{
        const url=entry.kind==='proforma'?'/api/invoices/'+entry.source_id+'/pdf':
          entry.kind==='historical_original'?
          '/api/external-invoice-originals/'+entry.source_id+'/original':
          '/api/restaurant/bills/'+entry.source_id+'/receipt';
        const title=entry.kind==='historical_original'?'Download stored original':
          entry.kind==='proforma'?'Download proforma PDF':'View saved receipt';
        const link=label('a',title,'secondary');link.href=url;
        if(entry.kind==='restaurant_receipt'){
          link.target='_blank';link.rel='noopener noreferrer';
        }else link.setAttribute('download','');
        actions.append(link);
      }
      row.append(info,actions);list.append(row);
    }
    billingRegisterOffset+=result.items.length;
    more.hidden=billingRegisterOffset>=result.total;
    more.textContent='Show more documents ('+(result.total-billingRegisterOffset)+' left)';
  }catch(error){
    if(version===billingRegisterRevision)
      $('#billing-register-list').append(label('p','Register search unavailable: '+error.message,'error'));
    more.hidden=true;
  }finally{button.disabled=false;more.disabled=false;}
}
$('#billing-register-search').onclick=()=>loadBillingRegister();
$('#billing-register-more').onclick=()=>loadBillingRegister(false);
$('#billing-register-clear').onclick=()=>{
  for(const id of ['query','from','to','booking','guest','company','number'])
    $('#billing-register-'+id).value='';
  $('#billing-register-kind').value='all';
  $('#billing-register-status').value='all';
  void loadBillingRegister();
};
for(const id of ['billing-register-query','billing-register-kind','billing-register-from','billing-register-to',
  'billing-register-booking','billing-register-guest','billing-register-company',
  'billing-register-number','billing-register-status']){
  $('#'+id).addEventListener('keydown',event=>{
    if(event.key==='Enter'){event.preventDefault();void loadBillingRegister();}
  });
}
let activeTaxProforma=null;
function openTaxDraft(invoice){
  activeTaxProforma=invoice;
  const form=$('#tax-draft-form');form.reset();
  form.elements.namedItem('recipient_address').value=invoice.snapshot.bill_to_address||'';
  const list=$('#tax-draft-sac-list');list.replaceChildren();
  const lines=invoice.snapshot.lines?.length?invoice.snapshot.lines:[{
    description:invoice.snapshot.category+' - '+invoice.snapshot.meal_plan+' basis'
  }];
  for(const line of lines){
    const row=label('div',undefined,'tax-sac-row');
    row.append(label('span',line.description));
    const select=label('select');select.name='sac_codes';
    for(const [value,title] of [['996311','Hotel room accommodation (996311)'],['996312','Campsite accommodation (996312)']]){
      const option=label('option',title);option.value=value;select.append(option);
    }
    select.setAttribute('aria-label','Service accounting code for '+line.description);
    const tax=label('select');tax.name='tax_rates';
    tax.setAttribute('aria-label','Review GST rate for '+line.description);
    for(const [rate,title] of [['5','5% without ITC (review only)'],
      ['18','18% (review only)']]){
      const option=label('option',title);option.value=rate;tax.append(option);
    }
    row.append(select,tax);list.append(row);
  }
  $('#tax-draft-message').textContent='';
  $('#tax-draft-dialog').showModal();
}
$('#close-tax-draft').onclick=()=>$('#tax-draft-dialog').close();
$('#cancel-tax-draft').onclick=()=>$('#tax-draft-dialog').close();
$('#tax-draft-form').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget,button=form.querySelector('[type=submit]'),message=$('#tax-draft-message');
  button.disabled=true;message.textContent='';
  try{
    const input={
      recipient_address:form.elements.namedItem('recipient_address').value,
      recipient_gstin:form.elements.namedItem('recipient_gstin').value,
      signatory_name:form.elements.namedItem('signatory_name').value,
      sac_codes:[...document.querySelectorAll('#tax-draft-sac-list select[name="sac_codes"]')].map(x=>x.value),
      tax_rates:[...document.querySelectorAll('#tax-draft-sac-list select[name="tax_rates"]')].map(x=>Number(x.value))
    };
    const draft=await api('/api/invoices/'+activeTaxProforma.id+'/tax-draft',
      {method:'POST',body:JSON.stringify(input)});
    $('#tax-draft-dialog').close();
    window.location.href='/api/tax-drafts/'+draft.id+'/pdf';
    alert('DRAFT ONLY. The document is not legally issued. Remaining blockers: '+draft.snapshot.readiness.blockers.join('; '));
  }catch(error){message.textContent=error.message;}
  finally{button.disabled=false;}
};

let ownerStaffPhoneUrl=null;
async function refreshOwnerStaffNetwork(){
  if(currentUser?.role!=='owner')return;
  const target=$('#owner-staff-network-status'),copy=$('#owner-staff-network-copy');
  const address=$('#owner-staff-network-address'),refresh=$('#owner-staff-network-refresh');
  if(refresh.disabled)return;
  const actor=currentUser;
  refresh.disabled=true;
  ownerStaffPhoneUrl=null;address.value='';address.hidden=true;copy.disabled=true;
  target.textContent='Checking configured phone access…';
  try{
    const data=await api('/api/network/staff-access');
    if(currentUser!==actor)return;
    ownerStaffPhoneUrl=data.mode==='staff_https'&&typeof data.phone_url==='string'&&
      /^https:\/\/\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(data.phone_url)?data.phone_url:null;
    address.value=ownerStaffPhoneUrl||'';
    address.hidden=!ownerStaffPhoneUrl;
    copy.disabled=!ownerStaffPhoneUrl;
    const ips=Array.isArray(data.lan_ip_candidates)?data.lan_ip_candidates.slice(0,8):[];
    target.textContent=ownerStaffPhoneUrl?
      'Configured address. Open it on the same hotel Wi-Fi using a trusted certificate and individual staff login. Phone connectivity is not yet verified.':
      data.mode==='staff_https'?'Configured HTTPS address unavailable. Ask owner/IT to review the network settings.':
      'FortLedger currently runs on this PC only. Candidate Windows LAN IP'+
      (ips.length===1?': ':'s: ')+(ips.join(', ')||'none detected')+
      '. These are identification hints, not live phone URLs. Use the existing hotel Wi-Fi/router; no second Wi-Fi network is needed. Enable Hotel LAN HTTPS in the tray once, using a trusted certificate and restricted firewall subnet.';
  }catch(error){
    if(currentUser===actor)target.textContent='Network check unavailable: '+error.message;
  }finally{refresh.disabled=false;}
}
$('#owner-staff-network-refresh').onclick=refreshOwnerStaffNetwork;
$('#owner-staff-network-copy').onclick=async()=>{
  if(currentUser?.role!=='owner'||!ownerStaffPhoneUrl)return;
  const actor=currentUser,url=ownerStaffPhoneUrl;
  const address=$('#owner-staff-network-address'),target=$('#owner-staff-network-status');
  try{
    await navigator.clipboard.writeText(url);
    if(currentUser===actor&&ownerStaffPhoneUrl===url)
      target.textContent='Address copied. Open on an authorized phone and verify certificate trust before login.';
  }catch{
    if(currentUser===actor&&ownerStaffPhoneUrl===url){
      address.focus();address.select();
      target.textContent='Copy unavailable. The configured address is selected for manual copying.';
    }
  }
};
async function refreshOwnerLanPrinter(){
  if(currentUser?.role!=='owner')return;
  const form=$('#owner-printer-form'),message=$('#owner-printer-message');
  try{
    const settings=await api('/api/printer/config');
    form.elements.namedItem('enabled').checked=settings.enabled;
    form.elements.namedItem('host').value=settings.host||'';
    form.elements.namedItem('port').value=String(settings.port||9100);
    $('#owner-printer-test').disabled=!settings.enabled;
    message.textContent=settings.enabled?
      'Saved Ethernet ESC/POS printer '+settings.host+':'+settings.port+
      ' ('+settings.source+'). Real paper is NOT verified; use the test-only slip.':
      'No printer enabled. Save a reserved private printer IPv4 to enable saved-receipt LAN printing.';
  }catch(error){
    $('#owner-printer-test').disabled=true;
    message.textContent='Printer setup could not be checked: '+error.message;
  }
}
$('#owner-printer-refresh').onclick=refreshOwnerLanPrinter;
$('#owner-printer-form').onsubmit=async event=>{
  event.preventDefault();
  if(currentUser?.role!=='owner')return;
  const form=event.currentTarget,enabled=form.elements.namedItem('enabled').checked,
    host=form.elements.namedItem('host').value.trim(),
    port=Number(form.elements.namedItem('port').value),
    message=$('#owner-printer-message'),button=$('#owner-printer-save');
  const description=enabled?'enable printing at '+host+':'+port:
    'disable future network receipt printing';
  if(!confirm('Save printer configuration to '+description+'? Existing bills and prior print history will not change.'))return;
  button.disabled=true;
  try{
    const data=await api('/api/printer/config',{
      method:'POST',body:JSON.stringify({enabled,host,port})
    });
    message.textContent=data.unchanged?'Printer setup was already saved.':
      'Printer setup saved. No printer connection or paper was tested. '+(enabled?
      'Use the TEST ONLY slip to check the cable and device.':'Receipt printing is disabled.');
    printerTestRequestId=null;
    await refreshOwnerLanPrinter();
  }catch(error){message.textContent='Printer setup not saved: '+error.message;}
  finally{button.disabled=false;}
};
let printerTestRequestId=null;
$('#owner-printer-test').onclick=async()=>{
  if(currentUser?.role!=='owner')return;
  if(!confirm('Send exactly one printer TEST ONLY slip? This is not a sale, invoice or payment. You must inspect physical paper.'))return;
  const button=$('#owner-printer-test'),message=$('#owner-printer-message');
  if(!printerTestRequestId)printerTestRequestId=crypto.randomUUID();
  button.disabled=true;
  try{
    let result;
    try{
      result=await api('/api/printer/test',{method:'POST',
        body:JSON.stringify({request_id:printerTestRequestId,confirm:true})});
    }catch(error){
      if(!(error instanceof TypeError))throw error;
      const prior=await api('/api/printer/test/request/'+printerTestRequestId);
      if(!prior.recorded)throw error;
      result=prior.status;
    }
    message.textContent=result.notice+' Test request #'+result.id+
      '. Same request is never printed twice.';
    printerTestRequestId=null;
  }catch(error){
    message.textContent='Test outcome uncertain: '+error.message+
      '. Do not blindly retry; inspect the printer. Retrying this same action keeps the prior request ID.';
  }finally{button.disabled=false;}
};
async function refreshOwnerConnections(){
  const owner=currentUser?.role==='owner';
  $('#owner-staff-network').hidden=!owner;
  $('#owner-printer-setup').hidden=!owner;
  if(owner)await Promise.all([refreshOwnerStaffNetwork(),refreshOwnerLanPrinter()]);
}
let staffPinOwnerEnabled=false;
async function refreshStaffPinPanels(){
  const local=['127.0.0.1','localhost'].includes(window.location.hostname);
  const owner=currentUser?.role==='owner'&&local;
  const staff=['frontdesk','cashier'].includes(currentUser?.role)&&local;
  $('#owner-staff-pin').hidden=!owner;
  $('#profile-quick-pin').hidden=!staff;
  if(owner){
    try{
      const data=await api('/api/system/staff-pin');
      staffPinOwnerEnabled=Boolean(data.enabled);
      $('#owner-staff-pin-state').textContent=staffPinOwnerEnabled?
        'Quick PIN enabled on this computer. Staff must enroll individually.':
        'Quick PIN disabled (default). Password sign-in remains available.';
      $('#owner-staff-pin-toggle').textContent=staffPinOwnerEnabled?'Disable and revoke all quick PINs':
        'Enable staff quick PIN';
    }catch(error){$('#owner-staff-pin-state').textContent='Policy unavailable: '+error.message;}
  }
  if(staff){
    try{
      const data=await api('/api/me/quick-pin');
      const button=$('#profile-quick-pin-form').querySelector('[type=submit]');
      button.disabled=!data.available||currentUser.login_method==='pin';
      $('#profile-quick-pin-revoke').disabled=!data.enrolled||currentUser.login_method==='pin';
      $('#profile-quick-pin-state').textContent=currentUser.login_method==='pin'?
        'You signed in using a PIN. Sign out and use your full password to enroll, change or revoke it.':
        !data.available?'Quick PIN is not enabled on this computer. Ask the owner to enable it.':
        data.enrolled?'This browser has a registered quick PIN. You can reset or revoke it.':
          'This browser is not enrolled yet. Enter your current password to register it.';
    }catch(error){$('#profile-quick-pin-state').textContent='PIN status unavailable: '+error.message;}
  }
}
$('#owner-staff-pin-form').onsubmit=async event=>{
  event.preventDefault();
  if(!currentUser||currentUser.role!=='owner')return;
  const form=event.currentTarget,button=$('#owner-staff-pin-toggle'),message=$('#owner-staff-pin-message');
  const enable=!staffPinOwnerEnabled;
  if(!confirm((enable?'Enable':'Disable')+' local staff PIN quick sign-in? '+
    (enable?'Each staff member must enroll with their full password; this does not enable phones.':
      'This immediately revokes all enrolled quick PIN credentials and PIN sessions.')))return;
  button.disabled=true;
  try{
    await api('/api/system/staff-pin',{method:'POST',body:JSON.stringify({
      enabled:enable,current_password:form.elements.namedItem('current_password').value
    })});
    message.textContent=enable?'Quick PIN enabled only on this local computer.':
      'Quick PIN disabled. All saved PIN credentials and PIN sessions revoked.';
    form.reset();await refreshStaffPinPanels();
  }catch(error){message.textContent='PIN policy not changed: '+error.message;}
  finally{button.disabled=false;form.elements.namedItem('current_password').value='';}
};
$('#profile-quick-pin-form').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget,button=form.querySelector('[type=submit]'),
    message=$('#profile-quick-pin-message');
  if(!['frontdesk','cashier'].includes(currentUser?.role))return;
  const body=Object.fromEntries(new FormData(form));
  if(!/^[0-9]{6}$/.test(body.pin)||body.pin!==body.confirm_pin){
    message.textContent='Enter and confirm the same six numeric digits.';return;
  }
  button.disabled=true;
  try{
    await api('/api/me/quick-pin',{method:'POST',body:JSON.stringify(body)});
    message.textContent='This local browser is registered. Next time choose Use staff PIN on sign-in.';
    await refreshStaffPinPanels();
  }catch(error){message.textContent='PIN enrollment not confirmed: '+error.message;}
  finally{form.reset();button.disabled=false;}
};
$('#profile-quick-pin-revoke').onclick=async()=>{
  const form=$('#profile-quick-pin-form'),message=$('#profile-quick-pin-message');
  const password=form.elements.namedItem('current_password').value;
  if(!password){message.textContent='Enter your current full password above before revoking quick PINs.';return;}
  if(!confirm('Revoke all registered PIN credentials for your account? You can still sign in using your password.'))return;
  const button=$('#profile-quick-pin-revoke');button.disabled=true;
  try{
    await api('/api/me/quick-pin',{method:'DELETE',body:JSON.stringify({current_password:password})});
    message.textContent='All your quick PIN credentials were revoked. Full password sign-in remains available.';
    await refreshStaffPinPanels();
  }catch(error){message.textContent='PINs not revoked: '+error.message;}
  finally{form.reset();button.disabled=false;}
};
async function renderProfile(){
  if(!currentUser)return;
  $('#profile-name').textContent=currentUser.display_name;
  $('#profile-role').textContent=currentUser.role==='frontdesk'?'Front desk':currentUser.role==='cashier'?'Restaurant cashier':
    currentUser.role==='owner'?'Owner / administrator':'Hotel manager';
  $('#profile-username').textContent='@'+currentUser.username+' · Local staff account';
  $('#profile-avatar').textContent=currentUser.display_name.trim().split(/\s+/).slice(0,2).map(x=>x[0]?.toUpperCase()||'').join('');
  $('#profile-form').elements.namedItem('display_name').value=currentUser.display_name;
  const perms=$('#profile-permissions');perms.replaceChildren();
  const labels=currentUser.permissions.includes('*')?['Full owner access']:currentUser.permissions.map(p=>p.replaceAll('.',' · '));
  for(const perm of labels)perms.append(label('span',perm,'permission-pill'));
  await refreshStaffPinPanels();
  await refreshOwnerConnections();
  if(currentUser.role==='owner'){
    const staff=await api('/api/staff');
    const list=$('#staff-list');list.replaceChildren();
    if(!staff.length)list.append(label('p','No staff accounts yet. Add your first staff member below.','muted'));
    for(const user of staff){
      const row=label('div',undefined,'staff-row');
      const detail=label('div');
      detail.append(label('strong',user.display_name),label('small','@'+user.username+' · '+user.role+' · '+(user.active?'Active':'Disabled')));
      const roleSelect=label('select');
      roleSelect.setAttribute('aria-label','Role for '+user.display_name);
      for(const [value,title] of [['manager','Manager'],['frontdesk','Front desk'],['cashier','Cashier']]){
        const opt=label('option',title);opt.value=value;roleSelect.append(opt);
      }
      roleSelect.value=user.role;
      roleSelect.onchange=async()=>{
        if(!confirm('Change role for '+user.display_name+' to '+roleSelect.value+'?')){
          roleSelect.value=user.role;return;
        }
        try{
          await api('/api/staff/'+user.id,{method:'PATCH',body:JSON.stringify({role:roleSelect.value})});
          await renderProfile();
        }catch(error){roleSelect.value=user.role;$('#staff-message').textContent=error.message;}
      };
      const toggle=label('button',user.active?'Disable':'Enable','secondary');
      toggle.onclick=async()=>{
        if(!confirm((user.active?'Disable':'Enable')+' account for '+user.display_name+'?'))return;
        try{
          await api('/api/staff/'+user.id,{method:'PATCH',body:JSON.stringify({active:!user.active})});
          await renderProfile();
        }catch(error){$('#staff-message').textContent=error.message;}
      };
      row.append(detail,roleSelect,toggle);list.append(row);
    }
  }
}
$('#release-status-check').onclick=async()=>{
  if(currentUser?.role!=='owner'||!can('system.update')||
     !['127.0.0.1','localhost'].includes(window.location.hostname))return;
  const button=$('#release-status-check'),message=$('#release-status-message');
  const items=$('#release-status-items'),machine=$('#release-status-machine');
  button.disabled=true;
  message.textContent='Reviewing redacted on-site evidence (no heavy server diagnostics)…';
  items.replaceChildren();machine.textContent='';
  try{
    const status=await api('/api/system/release-readiness');
    if(status.verdict!=='NOT RELEASED'||status.production_ready!==false)
      throw new Error('Unexpected release status; do not deploy');
    message.textContent='NOT RELEASED · '+status.evidence.attested+' of '+
      status.evidence.total+' on-site checks reported as operator-attested.';
    machine.textContent=status.full_machine_diagnostics_performed?
      'Machine checks: '+status.machine_checks.passed+' pass · '+
        status.machine_checks.warnings+' warning(s) · '+
        status.machine_checks.failed+' failure(s).':
      'Full machine diagnostics were NOT run here. Use Diagnose FortLedger.cmd in a safe maintenance window and separately verify the off-device backup.';
    for(const gate of status.gates){
      const li=label('li');
      li.append(label('strong',gate.label),label('span',gate.status));
      items.append(li);
    }
    if(status.blocking_checks?.length){
      const li=label('li');
      li.append(label('strong','Local diagnostic exceptions'),
        label('span',status.blocking_checks.map(c=>c.name+' ('+c.status+')').join('; ')));
      items.append(li);
    }
    items.append(label('li',status.notice,'muted'));
  }catch(error){
    message.textContent='Release readiness could not be verified: '+error.message+
      '. FortLedger remains NOT RELEASED.';
  }finally{button.disabled=false;}
};
$('#backup-center-prepare').onclick=async()=>{
  if(currentUser?.role!=='owner'||!can('system.update')||
    !['127.0.0.1','localhost'].includes(window.location.hostname))return;
  const button=$('#backup-center-prepare'),message=$('#backup-center-prepare-state');
  button.disabled=true;
  message.dataset.state='checking';
  message.textContent='Creating an external encrypted backup and testing a complete recovery…';
  try{
    const result=await api('/api/system/backup-prepare',{
      method:'POST',body:JSON.stringify({})
    });
    if(result.state!=='prepared'||result.isolated_restore_verified!==true||
       result.owner_credential_recoverable!==true)
      throw new Error('Protected backup verification was not confirmed');
    message.dataset.state='prepared';
    message.textContent=result.detail;
    // Deliberate and read-only: show the newly created backup's health.
    $('#backup-center-check').click();
  }catch(error){
    message.dataset.state='failed';
    message.textContent='Independent recovery backup was not prepared: '+error.message+
      ' Your existing hotel data was not changed. The compatible new installer prepares its own verified local checkpoint.';
  }finally{button.disabled=false;}
};
$('#backup-center-check').onclick=async()=>{
  if(!can('system.update'))return;
  const button=$('#backup-center-check'),state=$('#backup-center-state');
  button.disabled=true;state.textContent='Checking latest encrypted snapshot…';
  try{
    const report=await api('/api/system/backup-verify');
    state.textContent=report.detail;
    state.dataset.state=report.state;
  }catch(error){
    state.dataset.state='failed';
    state.textContent='Backup verification could not be completed: '+error.message;
  }finally{button.disabled=false;}
};
let approvedUpdateSha=null,installerDownloadUrl=null;
$('#update-center-download').onclick=()=>{
  if(!can('system.update')||!isLocalUpdateHost()||!installerDownloadUrl)return;
  // User-initiated host action, never an automatic executable download/run.
  window.open(installerDownloadUrl,'_blank','noopener,noreferrer');
};
$('#update-center-check').onclick=async()=>{
  if(!can('system.update')||!isLocalUpdateHost())return;
  const button=$('#update-center-check'),message=$('#update-center-state');
  const versions=$('#update-center-versions');
  button.disabled=true;message.dataset.state='checking';
  message.textContent='Checking installation status…';
  versions.textContent='';
  approvedUpdateSha=null;installerDownloadUrl=null;
  $('#update-center-download').hidden=true;
  $('#update-center-readiness').hidden=true;
  $('#update-center-install').hidden=true;
  $('#update-center-install').disabled=true;
  try{
    const state=await api('/api/system/updates');
    message.textContent=state.message;
    message.dataset.state=state.state;
    if(state.platform==='windows'&&
      ['installer_update_available','source_update_available','new_revision'].includes(state.state)&&
      state.available===true&&currentUser?.role==='owner')
      $('#owner-update-notice').hidden=false;
    else $('#owner-update-notice').hidden=true;
    const short=sha=>/^[a-f0-9]{12}$/i.test(sha||'')?sha:'Unavailable';
    const installerManaged=['installer_managed','installer_update_available','installer_check_unavailable','source_update_available','source_up_to_date','source_ci_pending','source_history_blocked','source_check_unavailable'].includes(state.state);
    versions.textContent=installerManaged?('Windows desktop · installed: '+short(state.current)+' · GitHub main: '+short(state.remote)):(
      'Installed: '+short(state.current)+' · GitHub main: '+short(state.remote));
    $('#update-center-desktop').hidden=!['installer_managed','installer_update_available','installer_check_unavailable','source_update_available'].includes(state.state);
    const verifiedUrl=/^https:\/\/github\.com\/tchouhanjsm\/fortledger\/actions\/runs\/[0-9]+\/artifacts\/[0-9]+$/.test(state.download_url||'');
    if(state.platform==='windows'&&state.state==='installer_update_available'&&state.available===true&&verifiedUrl){
      installerDownloadUrl=state.download_url;
      // Do not tempt a second installer download before the supervisor has
      // had a chance to check whether an in-place patch is available.
      $('#update-center-download').hidden=true;
    }
    $('#update-center-windows').hidden=state.platform!=='windows'||installerManaged;
    $('#update-center-mac').hidden=state.platform!=='mac';
    if(state.platform==='windows'&&['new_revision','installer_update_available','source_update_available'].includes(state.state)){
      const readiness=await api('/api/system/updates/readiness');
      const panel=$('#update-center-readiness'),list=$('#update-center-blockers');
      panel.hidden=false;list.replaceChildren();
      for(const blocker of readiness.blockers||[])list.append(label('li',blocker));
      const choice=chooseWindowsUpdateAction(state,readiness);
      const ready=installerManaged?choice.show_in_place:
        Boolean(readiness.ready)&&/^[a-f0-9]{40}$/i.test(readiness.target_sha||'');
      if(installerManaged){
        installerDownloadUrl=choice.installer_download_url;
        $('#update-center-download').hidden=!choice.show_verified_installer;
        $('#update-center-desktop').hidden=!(choice.show_verified_installer||choice.show_in_place);
      }
      $('#update-center-readiness-status').textContent=installerManaged?
        (choice.guidance+(readiness.recovery_scope==='local_checkpoint'?
          ' The protected checkpoint is on this PC only. Independent disaster recovery remains pending.':'')):
        ready?
          (readiness.update_mode==='code_only'?
            'Verified code-only update ready. No reinstall: FortLedger will finish work, patch reviewed app files and restart.':
            'Verified GitHub commit, protected backup configuration and external supervisor are ready.'):
          'One-click code update is blocked until the listed safety checks pass. Review the blockers before restarting.';
      if(ready){
        approvedUpdateSha=readiness.target_sha;
        $('#update-center-install').textContent=readiness.update_mode==='code_only'?
          'Apply code update & restart':'Install verified update & restart';
        $('#update-center-install').hidden=false;
        $('#update-center-install').disabled=false;
        const ci=$('#update-center-ci');ci.replaceChildren();
        if(/^https:\/\/github\.com\/tchouhanjsm\/fortledger\/actions\/runs\/[0-9]+$/.test(readiness.ci_run_url||'')){
          const link=label('a','View passed Windows, Linux and browser checks');
          link.href=readiness.ci_run_url;link.target='_blank';link.rel='noopener noreferrer';ci.append(link);
        }
      }else $('#update-center-ci').textContent='';
    }
  }catch(error){
    message.dataset.state='unavailable';
    message.textContent='Update check failed: '+error.message;
  }finally{button.disabled=false;}
};
$('#update-center-install').onclick=async()=>{
  if(!can('system.update')||!/^[a-f0-9]{40}$/i.test(approvedUpdateSha||''))return;
  const accepted=await confirmAction({
    title:'Install verified FortLedger update?',
    detail:'Confirm all staff have finished their booking or bill forms. The owner-only updater finishes active requests, verifies the protected recovery snapshot and pinned code hashes, then applies reviewed source files. This needs no installer download or post-update startup verification gate.',
    confirmLabel:'Finish work & update'
  });
  if(!accepted)return;
  const button=$('#update-center-install');
  button.disabled=true;
  $('#update-center-readiness-status').textContent='Contacting the local supervisor…';
  try{
    const response=await api('/api/system/updates/install',{
      method:'POST',body:JSON.stringify({
        confirmation:'stop_after_current_requests',
        target_sha:approvedUpdateSha
      })
    });
    if(!response.accepted)throw new Error('The local supervisor did not accept the request');
    $('#update-center-readiness-status').textContent=
      'Update accepted by the desktop supervisor. Existing requests will finish, then verified code will be applied and FortLedger restarted. When localhost returns, reload and sign in. Do not submit another update request.';
  }catch(error){
    $('#update-center-readiness-status').textContent=
      'Update acceptance could not be confirmed: '+error.message+
      '. Verify FortLedger is still running before retrying or recording another financial transaction.';
  }finally{approvedUpdateSha=null;}
};
$('#profile-password-form').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget,message=$('#profile-password-message');
  const values=Object.fromEntries(new FormData(form));
  if(values.new_password!==values.confirm_password){
    message.textContent='New passwords do not match.';return;
  }
  const button=form.querySelector('[type=submit]');button.disabled=true;message.textContent='';
  try{
    await api('/api/me/password',{method:'POST',body:JSON.stringify({
      current_password:values.current_password,new_password:values.new_password
    })});
    form.reset();
    window.location.href='/login.html';
  }catch(error){message.textContent=error.message;}
  finally{button.disabled=false;}
};
$('#profile-form').onsubmit=async event=>{
  event.preventDefault();
  const message=$('#profile-message');
  try{
    await api('/api/me',{method:'PATCH',body:JSON.stringify({
      display_name:event.currentTarget.elements.namedItem('display_name').value
    })});
    message.textContent='Profile updated.';
    await load();
  }catch(error){message.textContent=error.message;}
};
$('#staff-create').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget,message=$('#staff-message');
  const submit=form.querySelector('[type=submit]');submit.disabled=true;message.textContent='';
  try{
    await api('/api/staff',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(form)))});
    form.reset();message.textContent='Staff account created.';
    await renderProfile();
  }catch(error){message.textContent=error.message;}
  finally{submit.disabled=false;}
};
let invoiceBookingId=null;
let invoiceBookingReview=null,invoiceBookingActorId=null,linkedInvoiceState='ready',linkedInvoiceChecking=false;
let invoiceBookingAfterCreate=false;
$('#invoice-create-proforma').onclick=()=>{
  const id=Number($('#invoice-booking-select').value);
  const booking=bookings.find(b=>b.id===id);
  if(!booking){$('#invoice-quick-message').textContent='Select an existing reservation first.';return;}
  createInvoice(booking);
};
$('#invoice-new-booking').onclick=()=>{
  openNew();invoiceBookingAfterCreate=true;
  $('#invoice-quick-message').textContent='Save the reservation; its proforma editor opens automatically here.';
};
let activeDraft=null,draftRevision=0,draftBusy=false;
let draftActorId=null,draftMissingReference=null,recoveredDraft=null;
let savedProforma='';
const draftIntentKey=()=>opaqueIntentKey('direct-draft','invoices.write');
function checkDraftOperator(){
  if(currentUser?.id!==draftActorId||!can('invoices.write'))throw new Error('Signed-in operator changed; reopen the draft.');
}
function draftFormComparable(body){
  return JSON.stringify({
    ...Object.fromEntries(['guest_name','bill_to','bill_to_address','checkin','checkout','advance']
      .map(key=>[key,String(body[key]??'').trim()])),
    lines:(body.lines||[]).map(line=>Object.fromEntries(['description','rooms','nights','rate']
      .map(key=>[key,String(line[key]??'').trim()])))
  });
}
function sameDraftForm(body){return draftFormComparable(directBody($('#invoice-form')))===draftFormComparable(body);}
function updateDraftRecoveryControls(){
  const panel=$('#draft-recovery'),save=$('#draft-save');
  if(invoiceBookingId!==null||activeDraft){panel.hidden=true;save.disabled=draftBusy;return;}
  try{
    checkDraftOperator();
    const reference=localStorage.getItem(draftIntentKey());
    if(reference&&recoveredDraft&&reference!==recoveredDraft.reference){
      recoveredDraft=null;draftMissingReference=null;
      $('#draft-recovery-message').textContent='Another draft is unconfirmed. Check the earlier draft before saving.';
    }
    const known=Boolean(recoveredDraft);
    panel.hidden=!reference&&!known;
    save.disabled=draftBusy||known||Boolean(reference&&reference!==draftMissingReference);
    $('#draft-recover').hidden=!reference||known;
    $('#draft-use-recovered').hidden=!known;
    $('#draft-keep-separate').hidden=!known||sameDraftForm(recoveredDraft.draft.body);
    for(const id of ['draft-recover','draft-use-recovered','draft-keep-separate'])$('#'+id).disabled=draftBusy;
  }catch(error){
    panel.hidden=false;save.disabled=true;
    $('#draft-recovery-message').textContent='Draft recovery unavailable: '+error.message+'. No new draft was saved.';
  }
}
function showRecoveredDraft(draft,reference){
  if(!Number.isSafeInteger(draft?.id)||draft.id<1||!Number.isSafeInteger(draft.version)||
    !draft.body||!Array.isArray(draft.body.lines))
    throw new Error('Earlier saved draft could not be verified.');
  recoveredDraft={draft,reference};draftMissingReference=null;
  const body=draft.body;
  $('#draft-recovery-message').textContent='Earlier draft #'+draft.id+' recovered · '+body.guest_name+
    (body.bill_to?' · Bill to '+body.bill_to:'')+(body.checkin?' · '+body.checkin+' → '+(body.checkout||'not entered'):'')+
    ' · '+body.lines.length+' line(s)'+(body.advance!==''?' · Stated advance ₹'+body.advance:'')+
    '. No new draft was created. Open the saved draft or acknowledge it and keep separate unsaved entries.';
}
async function inspectDraftReference(reference){
  checkDraftOperator();
  const result=await api('/api/invoices/drafts/request/'+encodeURIComponent(reference),{cache:'no-store'});
  if(result.draft){showRecoveredDraft(result.draft,reference);return true;}
  if(result.draft!==null)throw new Error('Earlier draft lookup could not be verified.');
  draftMissingReference=reference;recoveredDraft=null;
  $('#draft-recovery-message').textContent='No saved draft was found. Review the original draft entries, then explicitly retry with the same reference.';
  return false;
}
async function checkEarlierDraft(){
  if(draftBusy||activeDraft||invoiceBookingId!==null)return;
  draftBusy=true;updateDraftRecoveryControls();previewInvoice();
  try{
    const key=draftIntentKey();
    await withOpaqueIntent(key,async()=>{
      const reference=localStorage.getItem(key);
      if(reference)await inspectDraftReference(reference);
    },{readOnly:true});
  }catch(error){
    draftMissingReference=null;recoveredDraft=null;
    $('#draft-recovery-message').textContent='Earlier draft not confirmed: '+error.message+'. Check again before saving another draft.';
  }finally{draftBusy=false;updateDraftRecoveryControls();previewInvoice();}
}
$('#draft-recover').onclick=()=>checkEarlierDraft();
async function acknowledgeRecoveredDraft(open){
  if(draftBusy||!recoveredDraft||activeDraft||invoiceBookingId!==null)return;
  const known=recoveredDraft;
  draftBusy=true;updateDraftRecoveryControls();previewInvoice();
  try{
    checkDraftOperator();
    const key=draftIntentKey();
    await withOpaqueIntent(key,async()=>{
      const reference=localStorage.getItem(key);
      if(reference&&reference!==known.reference){await inspectDraftReference(reference);return;}
      const latest=reference?(await api('/api/invoices/drafts/request/'+encodeURIComponent(reference),{cache:'no-store'})).draft:
        await api('/api/invoices/drafts/'+known.draft.id,{cache:'no-store'});
      if(!latest||latest.id!==known.draft.id)throw new Error('Earlier draft is no longer verified; check before continuing.');
      showRecoveredDraft(latest,known.reference);
      if(open){
        if(savedProforma!==JSON.stringify(directBody($('#invoice-form')))&&!sameDraftForm(latest.body)&&
          !await confirmAction({title:'Open recovered saved draft?',detail:'The separate unsaved entries currently in this editor will be discarded.',
            confirmLabel:'Open saved draft',danger:true}))return;
        acknowledgeOpaqueIntent(key,known.reference);
        $('#invoice-dialog').close();openDirectProforma(latest,false);
        $('#draft-status').textContent='Recovered draft #'+latest.id+' opened. No new draft was created.';
      }else{
        if(sameDraftForm(latest.body))return;
        acknowledgeOpaqueIntent(key,known.reference);
        recoveredDraft=null;draftMissingReference=null;
        $('#draft-status').textContent='Earlier draft #'+latest.id+' acknowledged. Current entries remain a separate unsaved draft.';
      }
      void loadDrafts();
    });
  }catch(error){$('#draft-recovery-message').textContent='Earlier draft not confirmed: '+error.message+'. Check again before saving another draft.';}
  finally{draftBusy=false;updateDraftRecoveryControls();previewInvoice();}
}
$('#draft-use-recovered').onclick=()=>acknowledgeRecoveredDraft(true);
$('#draft-keep-separate').onclick=()=>acknowledgeRecoveredDraft(false);
async function loadDrafts(){
  const revision=++draftRevision;
  if(!can('invoices.write'))return;
  const picker=$('#draft-picker');
  try{
    const drafts=await api('/api/invoices/drafts');
    if(revision!==draftRevision)return;
    const previous=picker.value;
    picker.replaceChildren();
    for(const draft of drafts){
      const text=['#'+draft.id,draft.guest_name,draft.checkin,draft.checkout].filter(Boolean).join(' · ');
      picker.add(new Option(text,String(draft.id),false,previous===String(draft.id)));
    }
    $('#saved-proformas').hidden=!drafts.length;
    $('#draft-message').textContent='';
  }catch(error){
    if(revision===draftRevision)$('#draft-message').textContent='Drafts unavailable. '+error.message;
  }
}
async function openDraft(copy){
  const id=$('#draft-picker').value;
  if(!id||draftBusy)return;
  const button=$('#draft-open'),duplicate=$('#draft-copy');
  button.disabled=duplicate.disabled=true;
  try{
    const draft=await api('/api/invoices/drafts/'+id);
    if($('#invoice-dialog').open||$('#invoices').hidden)return;
    openDirectProforma(draft,copy);
  }catch(error){$('#draft-message').textContent=error.message;}
  finally{button.disabled=duplicate.disabled=false;}
}
$('#draft-open').onclick=()=>openDraft(false);
$('#draft-copy').onclick=()=>openDraft(true);
function directBody(form){
  const body={lines:readInvoiceLines()};
  for(const key of ['guest_name','bill_to','bill_to_address','checkin','checkout','advance'])
    body[key]=form.elements.namedItem(key).value;
  return body;
}
$('#draft-save').onclick=async()=>{
  const form=$('#invoice-form');
  if(invoiceBookingId!==null||draftBusy||form.querySelector('[type=submit]').dataset.busy==='true')return;
  const body=directBody(form);
  if(!body.guest_name.trim()){form.elements.guest_name.focus();form.elements.guest_name.reportValidity();return;}
  draftBusy=true;updateDraftRecoveryControls();previewInvoice();
  $('#invoice-error').textContent='';
  const complete=draft=>{
    activeDraft={id:draft.id,version:draft.version};
    $('#draft-save').textContent='Save draft';
    savedProforma=JSON.stringify(body);
    $('#draft-status').textContent=savedProforma===JSON.stringify(directBody(form))?
      'Draft #'+draft.id+' saved in Invoices.':'New changes are unsaved.';
    void loadDrafts();
  };
  try{
    if(activeDraft){
      const draft=await api('/api/invoices/drafts',{method:'POST',body:JSON.stringify({...activeDraft,body})});
      complete(draft);return;
    }
    checkDraftOperator();
    const key=draftIntentKey();
    await withOpaqueIntent(key,async()=>{
      let reference=localStorage.getItem(key);
      if(recoveredDraft&&(!reference||reference===recoveredDraft.reference))return;
      if(reference){
        const wasReviewed=reference===draftMissingReference;
        if(await inspectDraftReference(reference))return;
        if(!wasReviewed)return;
        if(!confirm('No earlier saved draft was found. Confirm these are the original draft entries and retry using the same reference?'))return;
      }else reference=retainOpaqueIntent(key);
      let draft;
      try{
        draft=await api('/api/invoices/drafts',{method:'POST',body:JSON.stringify({body,request_id:reference,
          expected_actor_id:draftActorId})});
      }catch(error){
        try{
          if(await inspectDraftReference(reference))return;
          $('#draft-recovery-message').textContent='Draft save not confirmed: '+error.message+
            '. No saved draft was found. Review and retry with the same reference.';
        }catch(lookupError){
          draftMissingReference=null;recoveredDraft=null;
          $('#draft-recovery-message').textContent='Draft save not confirmed and lookup unavailable: '+lookupError.message+
            '. Check earlier draft before saving another.';
        }
        return;
      }
      if(draft.already_recorded){showRecoveredDraft(draft,reference);return;}
      if(!Number.isSafeInteger(draft.id)||draft.id<1||!Number.isSafeInteger(draft.version)||!draft.body)
        throw new Error('Draft save response could not be verified.');
      acknowledgeOpaqueIntent(key,reference);draftMissingReference=null;recoveredDraft=null;
      complete(draft);
    });
  }catch(error){
    $('#invoice-error').textContent=error.message;
    if(activeDraft&&error.httpStatus===409){
      activeDraft=null;
      $('#invoice-dialog-title').textContent='Unsaved copy';
      $('#draft-save').textContent='Save as new draft';
    }
  }
  finally{draftBusy=false;updateDraftRecoveryControls();previewInvoice();}
};
async function closeInvoiceEditor(){
  if(draftBusy||linkedInvoiceChecking||$('#invoice-form [type=submit]').dataset.busy==='true')return;
  if(savedProforma!==JSON.stringify(directBody($('#invoice-form')))){
    const discard=await confirmAction({title:'Discard unsaved changes?',
      detail:invoiceBookingId===null?'Return to the proforma and choose Save draft to keep your changes.':'Your unsaved recipient and line changes have not been issued. The saved original, if any, remains unchanged.',
      confirmLabel:'Discard changes',danger:true});
    if(!discard)return;
  }
  $('#invoice-dialog').close();
}
$('#invoice-dialog').addEventListener('cancel',event=>{
  event.preventDefault();
  void closeInvoiceEditor();
});
// Track only values we supplied during this edit. A typed change takes ownership.
let suggestedPayer=null,suggestedAddress=null;
function clearInvoiceOptions(){
  suggestedPayer=null;suggestedAddress=null;
  invoiceSearch('',()=>{});
  for(const box of [$('#invoice-guest-options'),$('#invoice-address-options')]){
    box.replaceChildren();box.hidden=true;
  }
}
function suggestBillingAddress(){
  const box=$('#invoice-address-options'),fields=$('#invoice-form').elements;
  box.replaceChildren();box.hidden=true;
  const name=fields.bill_to.value.trim().toLowerCase();
  if(!name||fields.bill_to_address.value.trim())return;
  const seen=new Set();
  for(const {snapshot,number} of invoices){
    if(snapshot?.bill_to?.trim().toLowerCase()!==name)continue;
    const address=snapshot.bill_to_address?.trim();
    if(!address||seen.has(address))continue;
    seen.add(address);
    const use=label('button','Use address from '+number+' · '+address,'secondary');
    use.type='button';
    use.onclick=()=>{
      if(fields.bill_to.value.trim().toLowerCase()!==name||fields.bill_to_address.value.trim())return;
      fields.bill_to_address.value=address;
      suggestedAddress=address;
      box.hidden=true;box.replaceChildren();
      $('#draft-status').textContent='';
      previewInvoice();
    };
    box.append(use);box.hidden=false;
    if(seen.size===3)break;
  }
}
function suggestInvoiceGuest(){
  const fields=$('#invoice-form').elements,box=$('#invoice-guest-options');
  const q=fields.guest_name.value.trim();
  box.hidden=true;box.replaceChildren();
  if(!can('guests.read')||q.length<2){invoiceSearch('',()=>{});return;}
  invoiceSearch(q,matches=>{
    if(!$('#invoice-dialog').open||invoiceBookingId!==null||fields.guest_name.value.trim()!==q)return;
    for(const guest of matches.slice(0,5)){
      const use=label('button',['Use '+guest.name,guest.company_name,'#'+guest.id].filter(Boolean).join(' · '),'secondary');
      use.type='button';
      use.onclick=()=>{
        fields.guest_name.value=guest.name;
        if(!fields.bill_to.value.trim()&&!fields.bill_to_address.value.trim()){
          suggestedPayer=guest.company_name||guest.name;
          fields.bill_to.value=suggestedPayer;
        }
        box.hidden=true;box.replaceChildren();
        $('#draft-status').textContent='';
        suggestBillingAddress();previewInvoice();
      };
      box.append(use);box.hidden=false;
    }
  },()=>{box.textContent='Guest lookup unavailable. Enter the billing details manually.';box.hidden=false;});
}
function refreshRoomDescriptions(){
  const list=$('#room-descriptions');list.replaceChildren();
  const categories=new Set(rooms.filter(r=>r.active&&r.category!=='Unassigned').map(r=>r.category));
  for(const category of categories)
    for(const plan of $('#booking-form [name=meal_plan]').options)
      list.append(new Option('',category+' - '+plan.value+' basis'));
}
function invoiceMode(direct){
  invoiceBookingReview=null;invoiceBookingActorId=null;linkedInvoiceState='ready';
  $('#linked-proforma-state').hidden=true;
  $('#linked-proforma-message').textContent='';
  $('#linked-proforma-original').replaceChildren();
  $('#linked-proforma-check').hidden=true;
  $('#invoice-edit-workspace').hidden=false;
  clearInvoiceOptions();refreshRoomDescriptions();
  draftActorId=null;draftMissingReference=null;recoveredDraft=null;
  $('#draft-recovery').hidden=true;
  $('#draft-recovery-message').textContent='';
  activeDraft=null;
  $('#draft-status').textContent='';
  $('#proforma-preview').open=window.matchMedia('(min-width: 1150px)').matches;
  $('#draft-save').hidden=!direct;
  $('#draft-save').textContent='Save draft';
  const form=$('#invoice-form');
  form.reset();
  $('#direct-dates').hidden=$('#direct-dates').disabled=!direct;
  $('#invoice-dialog-title').textContent=direct?'Proforma without booking':'Review and issue';
  $('#invoice-guidance').textContent=direct?
    'Reopen saved drafts in Invoices. An advance shown here does not record a payment.':
    'Edit accommodation lines before issuing. Saved proformas are immutable.';
  form.elements.bill_to.required=!direct;
  form.elements.bill_to.placeholder=direct?'Defaults to guest name':'';
  form.querySelector('[type=submit]').textContent=direct?'Download proforma PDF':'Issue proforma PDF';
  $('#cancel-invoice').textContent=direct?'Close':'Cancel';
  $('#invoice-error').textContent='';
  $('#invoice-line-list').replaceChildren();
  return form;
}
function directNights(){
  const fields=$('#invoice-form').elements;
  const nights=(fields.checkout.valueAsNumber-fields.checkin.valueAsNumber)/86400000;
  return nights>0&&nights<=366?nights:0;
}
function openDirectProforma(draft=null,copy=false){
  if(!can('invoices.write'))return;
  invoiceBookingId=null;
  const form=invoiceMode(true);
  draftActorId=currentUser?.id;
  form.elements.checkin.value=hotelToday();
  if(draft?.body){
    for(const key of ['guest_name','bill_to','bill_to_address','checkin','checkout','advance'])
      form.elements.namedItem(key).value=draft.body[key]??'';
    if(copy)form.elements.advance.value='';
    else activeDraft={id:draft.id,version:draft.version};
    $('#invoice-dialog-title').textContent=copy?'New copy':'Edit draft #'+draft.id;
    for(const line of draft.body.lines){
      makeInvoiceLine(line);
      if(Number(line.nights)!==directNights())
        $('#invoice-line-list').lastElementChild.querySelector('[name=nights]').dataset.manual='true';
    }
  }
  if(!$('#invoice-line-list').childElementCount)makeInvoiceLine({description:'',rooms:1,nights:1,rate:''});
  suggestBillingAddress();
  savedProforma=JSON.stringify(directBody(form));
  $('#invoice-dialog').showModal();
  // New proformas have a default check-in but require an empty checkout.
  // Start there so keyboard entry progresses through the form without backtracking.
  (form.elements.checkout.value?form.elements.guest_name:form.elements.checkout).focus();
  updateDraftRecoveryControls();
  if(!activeDraft){
    try{if(localStorage.getItem(draftIntentKey()))void checkEarlierDraft();}catch{}
  }
}
$('#direct-proforma').onclick=openDirectProforma;
async function downloadDirectProforma(form,body){
  const fields=form.elements;
  const response=await fetch('/api/invoices/direct/pdf',{method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({...body,checkin:fields.checkin.value,checkout:fields.checkout.value,
      advance:fields.advance.value||'0'})});
  if(!response.ok)throw new Error((await response.json()).error||'Download failed');
  if(!response.headers.get('content-type')?.startsWith('application/pdf'))throw new Error('Expected a PDF');
  const link=document.createElement('a');
  link.download=response.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1]||'proforma.pdf';
  link.href=URL.createObjectURL(await response.blob());
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),60000);
}
function makeInvoiceLine(item={description:'',rooms:1,nights:1,rate:0}){
  const row=label('div',undefined,'invoice-line-edit');
  for(const [key,title,value,type] of [
    ['description','Description',item.description,'text'],
    ['rooms','Rooms',item.rooms,'number'],
    ['nights','Nights',item.nights,'number'],
    ['rate','Rate/night (₹)',item.rate,'number']
  ]){
    const field=label('label',title);
    const input=label('input');input.name=key;input.type=type;input.required=true;input.value=value;
    if(type==='number'){input.min=key==='rate'?'0':'1';input.step=key==='rate'?'0.01':'1';if(key!=='rate')input.max=key==='rooms'?'7':'366';}
    if(key==='description'){input.maxLength=200;input.setAttribute('list','room-descriptions');}
    field.append(input);row.append(field);
  }
  const remove=label('button','Remove','secondary');remove.type='button';remove.onclick=()=>{row.remove();$('#draft-status').textContent='';previewInvoice();};
  row.append(remove);$('#invoice-line-list').append(row);
  previewInvoice();
}
function readInvoiceLines(){
  return [...document.querySelectorAll('.invoice-line-edit')].map(row=>Object.fromEntries(
    [...row.querySelectorAll('input')].map(x=>[x.name,x.value])
  ));
}
// Reuse the form values, with no HTTP calls or persisted invoice on each keystroke.
function renderProformaPaper(details,paid){
  const page=$('#proforma-paper');
  page.replaceChildren(label('small','PROFORMA  /  PREVIEW'),
    label('h3',businessSettings?.hotel_name||'Garh Jaisal Haveli'));
  function pair(name,value,klass=''){
    const row=label('div',undefined,'paper-row '+klass);
    row.append(label('span',name),label('strong',value));page.append(row);
  }
  pair('Bill to',details.bill_to);
  if(details.bill_to_address)page.append(label('p',details.bill_to_address));
  pair('Guest',details.guest_name);
  pair('Stay',details.checkin+' → '+details.checkout);
  page.append(label('small','ACCOMMODATION'));
  for(const line of details.lines){
    pair(line.rooms+' × '+line.description,money(line.total_paise));
    page.append(label('p',line.nights+' night(s) × '+money(line.rate_paise)));
  }
  page.append(label('small','SUMMARY'));
  pair('Taxable amount',money(details.taxable_paise));
  pair('GST included (5%)',money(details.gst_paise));
  pair('Total',money(details.total_paise));
  pair(invoiceBookingId===null?'Stated advance':'Advance',money(paid));
  pair(paid>details.total_paise?'Excess advance':'Balance due',money(Math.abs(details.total_paise-paid)),'paper-due');
  page.append(label('p','Preview only. The PDF includes the property terms and configured payment details.'));
}
function previewInvoice(){
  const form=$('#invoice-form'),invoice=$('#invoice-totals'),issue=form.querySelector('[type=submit]');
  const booking=invoiceBookingReview;
  const direct=invoiceBookingId===null;
  if(direct&&$('#invoice-dialog').open)updateDraftRecoveryControls();
  try{
    const body=directBody(form);
    if(direct&&form.elements.advance.validity.badInput)throw new Error('Enter a valid stated advance.');
    if(!direct&&!booking)throw new Error('Booked stay unavailable. Reopen the invoice editor.');
    const details=direct?normalizeDirectInvoiceInput(body):normalizeInvoiceInput(body,booking);
    const paid=direct?details.paid_paise:booking.paid_paise||0;
    if(!direct&&(!Number.isSafeInteger(booking.total_paise)||details.total_paise!==booking.total_paise))
      throw new Error('Must equal booked stay '+money(booking.total_paise));
    renderProformaPaper(details,paid);
    invoice.textContent=details.lines.length+' line(s) · Total '+money(details.total_paise)+
      ' · Advance '+money(paid)+' · Due '+money(Math.max(0,details.total_paise-paid))+
      (direct?' · GST included '+money(details.gst_paise):' · Matches booking');
    issue.disabled=draftBusy||issue.dataset.busy==='true'||(!direct&&linkedInvoiceState!=='ready');
    return !issue.disabled;
  }catch(error){
    $('#proforma-paper').textContent='Preview unavailable: '+error.message;
    invoice.textContent=error.message;
    issue.disabled=true;
    return false;
  }
}
function linkedInvoiceNotice(state,message){
  linkedInvoiceState=state;
  $('#linked-proforma-state').hidden=false;
  $('#linked-proforma-message').textContent=message;
  $('#linked-proforma-check').hidden=state==='original'||state==='ready';
  previewInvoice();
}
function showIssuedProforma(invoice,{keepDraft=true}={}){
  if(invoice.booking_id!==invoiceBookingId||!Number.isSafeInteger(invoice.id)||!invoice.snapshot)
    throw new Error('Issued proforma could not be verified. Check the original before continuing.');
  const s=invoice.snapshot,original=$('#linked-proforma-original');
  original.replaceChildren(label('strong','Saved original '+invoice.number+' · '+s.issued_on),
    label('p','Bill to: '+(s.bill_to||s.company_name||s.guest_name)),
    ...(s.bill_to_address?[label('p',s.bill_to_address)]:[]),
    label('p','Guest/group: '+s.guest_name+' · Stay '+s.checkin+' → '+s.checkout));
  const lines=s.lines??[{description:s.category+' - '+s.meal_plan+' basis',rooms:s.rooms_count,
    nights:s.nights,rate_paise:s.nightly_rate_paise,total_paise:s.total_paise}];
  for(const line of lines)
    original.append(label('p',line.rooms+' × '+line.description+' · '+line.nights+' night(s) × '+money(line.rate_paise)+' · '+money(line.total_paise)));
  original.append(label('p','Total '+money(s.total_paise)+' · Advance '+money(s.paid_paise)+' · Due '+money(s.due_paise)));
  const terms=label('details');terms.open=true;
  terms.append(label('summary','Original issued terms'),label('p',s.terms||'No terms stored on this historical original.'));
  const link=label('a','View original PDF','secondary');
  link.href='/api/invoices/'+invoice.id+'/pdf';link.setAttribute('download','');
  original.append(terms,link);
  $('#invoice-edit-workspace').hidden=!keepDraft;
  $('#invoice-dialog-title').textContent='Issued proforma · original';
  $('#invoice-guidance').textContent=keepDraft?
    'The editor below is a separate unsaved draft, not the immutable original. Its recipient and line changes cannot replace the issued document.':
    'This is the original saved proforma. Its recipient, terms and amounts are unchanged.';
  linkedInvoiceNotice('original','An original proforma already exists. No new document was issued or updated. View the actual saved original before sharing.');
}
async function checkLinkedProforma(){
  const bookingId=invoiceBookingId;
  if(bookingId===null)return;
  const result=await api('/api/bookings/'+bookingId+'/proforma',{cache:'no-store'});
  if(result.invoice){showIssuedProforma(result.invoice);return true;}
  if(result.invoice!==null)throw new Error('Original proforma lookup was not verified.');
  return false;
}
$('#linked-proforma-check').onclick=async()=>{
  if(invoiceBookingId===null||$('#invoice-form [type=submit]').dataset.busy==='true')return;
  const button=$('#linked-proforma-check');button.disabled=true;linkedInvoiceChecking=true;
  try{
    if(currentUser?.id!==invoiceBookingActorId)throw new Error('Signed-in operator changed; reopen the booking first.');
    if(await checkLinkedProforma())return;
    const current=(await api('/api/bookings',{cache:'no-store'})).find(b=>b.id===invoiceBookingId);
    if(!current||current.status==='cancelled')throw new Error('Booking no longer available for issuing.');
    invoiceBookingReview=current;
    linkedInvoiceNotice('ready','No issued original found. Review the current booking: '+current.guest_name+
      (current.company_name?' · '+current.company_name:'')+' · '+current.checkin+' → '+current.checkout+' · Booked total '+money(current.total_paise)+
      ' · Advance '+money(current.paid_paise)+'. Your unsaved recipient and lines were retained. Review them before issuing.');
    $('#invoice-error').textContent='';
  }catch(error){linkedInvoiceNotice('unknown','Could not verify the original or current booking: '+error.message+'. Nothing new was issued. Check again before continuing.');}
  finally{button.disabled=false;linkedInvoiceChecking=false;}
};
function createInvoice(booking){
  const existing=invoices.find(x=>x.booking_id===booking.id);
  invoiceBookingId=booking.id;
  const form=invoiceMode(false);
  invoiceBookingReview=booking;invoiceBookingActorId=currentUser?.id;
  form.elements.namedItem('guest_name').value=booking.guest_name;
  form.elements.namedItem('bill_to').value=booking.company_name||booking.guest_name;
  suggestBillingAddress();
  $('#invoice-line-list').replaceChildren();
  makeInvoiceLine({description:(booking.assigned_room||booking.category)+' - '+booking.meal_plan+' basis',
    rooms:booking.rooms_count,nights:booking.nights,rate:booking.nightly_rate_paise/100});
  savedProforma=JSON.stringify(directBody(form));
  $('#invoice-error').textContent='';
  if(existing)showIssuedProforma(existing,{keepDraft:false});
  $('#invoice-dialog').showModal();
}
$('#add-invoice-line').onclick=()=>{
  if(document.querySelectorAll('.invoice-line-edit').length>=20)return;
  $('#draft-status').textContent='';
  makeInvoiceLine(invoiceBookingId===null?{description:'',rooms:1,nights:directNights()||1,rate:''}:undefined);
};
$('#close-invoice').onclick=$('#cancel-invoice').onclick=closeInvoiceEditor;
$('#invoice-form').oninput=event=>{
  const fields=event.currentTarget.elements;
  const name=event.target.name;
  if(name==='bill_to_address')suggestedAddress=null;
  if(name==='bill_to'||(name==='guest_name'&&suggestedPayer!==null)){
    if(name==='guest_name'&&fields.bill_to.value===suggestedPayer)fields.bill_to.value='';
    suggestedPayer=null;
    if(suggestedAddress!==null&&fields.bill_to_address.value===suggestedAddress)fields.bill_to_address.value='';
    suggestedAddress=null;
  }
  if(['guest_name','bill_to','bill_to_address'].includes(name))suggestBillingAddress();
  if(invoiceBookingId===null&&name==='guest_name')suggestInvoiceGuest();
  if(invoiceBookingId===null){
    $('#invoice-error').textContent='';
    $('#draft-status').textContent='';
    if(event.target.name==='nights')event.target.dataset.manual='true';
    if(['checkin','checkout'].includes(event.target.name)&&directNights()){
      for(const field of document.querySelectorAll('#invoice-line-list [name=nights]'))
        if(!field.dataset.manual)field.value=directNights();
    }
  }
  previewInvoice();
};
$('#invoice-form').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget;
  const button=form.querySelector('[type=submit]');
  if(button.dataset.busy==='true'||!previewInvoice())return;
  button.dataset.busy='true';
  button.disabled=true;
  try{
    const body={
      guest_name:form.elements.namedItem('guest_name').value,
      bill_to:form.elements.namedItem('bill_to').value,
      bill_to_address:form.elements.namedItem('bill_to_address').value,
      lines:readInvoiceLines()
    };
    if(invoiceBookingId===null){
      $('#invoice-error').textContent='';
      await downloadDirectProforma(form,body);
      return;
    }
    // Keep the reviewed fields fixed until the issue outcome is known. A
    // lost response must never present a changed draft as the issued original.
    const fields=[...form.querySelectorAll('#invoice-edit-workspace input,#invoice-edit-workspace textarea,#invoice-edit-workspace button')];
    const disabled=fields.map(field=>field.disabled);
    fields.forEach(field=>field.disabled=true);
    try{
      let invoice;
      try{
        invoice=await api('/api/bookings/'+invoiceBookingId+'/proforma',
          {method:'POST',body:JSON.stringify({...body,expected_edit_token:invoiceBookingReview?.edit_review_token,
            expected_actor_id:invoiceBookingActorId})});
      }catch(error){
        linkedInvoiceNotice('unknown','Issue not confirmed: '+error.message+'. Check the original before trying again.');
        try{
          if(!await checkLinkedProforma())linkedInvoiceNotice('review','No issued original was found. Refresh the current booking review before trying again. Your unsaved edits are retained.');
        }catch(lookupError){
          linkedInvoiceNotice('unknown','Issue not confirmed and original lookup unavailable: '+lookupError.message+'. Your unsaved edits remain. Check again before trying another issue.');
        }
        return;
      }
      if(invoice.already_existed){showIssuedProforma(invoice);return;}
      try{await load();}
      catch(error){showIssuedProforma(invoice);return;}
      $('#invoice-dialog').close();
      window.location.href='/api/invoices/'+invoice.id+'/pdf';
    }finally{fields.forEach((field,index)=>field.disabled=disabled[index]);}
  }catch(error){$('#invoice-error').textContent=error.message;}
  finally{
    delete button.dataset.busy;
    if($('#invoice-dialog').open)previewInvoice();
  }
};

/* Booking editor safety: an accidental dismissal must not silently discard work.
   The snapshot covers native fields AND physical room assignment checkboxes. */
let bookingFormBaseline='',bookingSavePending=false,editingBookingReview=null;
function bookingFormSnapshot(){
  const form=$('#booking-form');
  const fields=[...form.elements].filter(element=>element.name&&!element.disabled)
    .map(element=>[element.name,element.type==='checkbox'?element.checked:element.value]);
  const roomIds=[...document.querySelectorAll('#room-assignment-list input:checked')]
    .map(input=>Number(input.value)).sort((a,b)=>a-b);
  return JSON.stringify({fields,roomIds});
}
function captureBookingBaseline(){bookingFormBaseline=bookingFormSnapshot();}
function closeBookingEditor(){
  if(bookingSavePending)return;
  if(bookingFormSnapshot()!==bookingFormBaseline&&
      !confirm('Discard unsaved booking changes? No reservation will be saved.'))return;
  $('#booking-dialog').close();
  invoiceBookingAfterCreate=false;
}
$('#booking-dialog').addEventListener('cancel',event=>{
  if(bookingSavePending){event.preventDefault();return;}
  if(bookingFormSnapshot()!==bookingFormBaseline&&
     !confirm('Discard unsaved booking changes? No reservation will be saved.'))event.preventDefault();
});
function setAllocationEditorMode(locked){
  for(const field of $('#booking-form').elements)
    if(field.name&&field.id!=='initial-advance'&&field.id!=='advance-method')field.disabled=locked;
}
function openNew(){
  editingId=null;editingBookingReview=null;
  setAllocationEditorMode(false);
  const f=$('#booking-form');f.reset();
  delete f.dataset.pendingRequestId;
  refreshGuestPicker('');
  $('#dialog-title').textContent='Add a booking';$('#booking-submit').textContent='Save booking';
  $('#booking-extras').open=false;
  $('#initial-advance').disabled=false;$('#initial-advance').closest('label').hidden=false;
  $('#advance-method').disabled=false;$('#advance-method').closest('label').hidden=false;
  setMessage('');updateRoomOptions();updatePreview();captureBookingBaseline();$('#booking-dialog').showModal();
}
function openEdit(b){
  if(!can('bookings.write')||b.edit_mode==='locked'){
    alert('This booking cannot be edited. Issued proformas and completed bookings remain locked.');return;
  }
  setAllocationEditorMode(b.edit_mode==='allocate');
  editingId=b.id;editingBookingReview={token:b.edit_review_token,paid_paise:b.paid_paise,actorId:currentUser?.id,status:b.status,roomIds:b.room_ids||[],allocationOnly:b.edit_mode==='allocate',roomsCount:b.rooms_count};
  const form=$('#booking-form');form.reset();
  delete form.dataset.pendingRequestId;
  refreshGuestPicker(b.guest_id||'');
  ['guest_name','company_name','checkin','checkout','rooms_count','meal_plan','nightly_rate','pickup_notes','stay_notes'].forEach(k=>{
    const field=form.elements.namedItem(k);
    field.value=k==='nightly_rate'?(b.nightly_rate_paise/100):(b[k]??'');
  });
  $('#category-select').value=b.category;updateRoomOptions(b.room_ids||[]);
  $('#booking-extras').open=Boolean(b.pickup_notes||b.stay_notes);
  $('#dialog-title').textContent=editingBookingReview.allocationOnly?'Assign physical rooms':'Edit booking';$('#booking-submit').textContent=editingBookingReview.allocationOnly?'Save room assignment':'Save changes';
  $('#initial-advance').disabled=true;$('#initial-advance').closest('label').hidden=true;
  $('#advance-method').disabled=true;$('#advance-method').closest('label').hidden=true;
  setMessage('');updatePreview();captureBookingBaseline();$('#booking-dialog').showModal();
}
function updatePreview(){
  if(editingBookingReview?.allocationOnly){
    const count=$('#room-assignment-list').querySelectorAll('input:checked').length;
    $('#form-total').textContent=count+' of '+editingBookingReview.roomsCount+' rooms assigned. Issued proforma, booking terms and payments remain unchanged.';
    return;
  }
  const form=$('#booking-form');const data=Object.fromEntries(new FormData(form));
  const a=Date.parse(data.checkin+'T00:00:00Z'),b=Date.parse(data.checkout+'T00:00:00Z');
  const nights=Number.isFinite(a)&&Number.isFinite(b)?(b-a)/86400000:0;
  const gross=nights*Number(data.rooms_count)*Number(data.nightly_rate);
  const advance=editingId?(editingBookingReview?.paid_paise||0)/100:Number(data.amount_paid||0);
  $('#form-total').textContent=nights>0&&Number.isFinite(gross)&&gross>=0?
    nights+' night(s) · Total '+new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format(gross)+' · Due '+new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format(Math.max(0,gross-advance)):
    'Enter valid dates, room count and GST-inclusive rate.';
}
/* Operational notes stay editable after invoice issuance; the financial
   contract and saved proforma remain untouched. */
let notesBookingId=null,notesSaveBusy=false;
function openBookingNotes(booking){
  notesBookingId=booking.id;
  const form=$('#booking-notes-form');
  form.elements.namedItem('pickup_notes').value=booking.pickup_notes||'';
  form.elements.namedItem('stay_notes').value=booking.stay_notes||'';
  $('#booking-notes-title').textContent='Booking #'+booking.id+' · Operational notes';
  $('#booking-notes-guest').textContent=booking.guest_name+' · '+fmtDay(booking.checkin)+' – '+fmtDay(booking.checkout);
  $('#booking-notes-message').textContent='';
  $('#booking-notes-save').hidden=!can('bookings.write');
  for(const field of form.querySelectorAll('textarea'))field.readOnly=!can('bookings.write');
  $('#booking-notes-dialog').showModal();
}
$('#booking-notes-cancel').onclick=()=>{if(!notesSaveBusy)$('#booking-notes-dialog').close();};
$('#booking-notes-close').onclick=()=>{if(!notesSaveBusy)$('#booking-notes-dialog').close();};
$('#booking-notes-dialog').addEventListener('cancel',event=>{
  if(notesSaveBusy)event.preventDefault();
});
$('#booking-notes-form').onsubmit=async event=>{
  event.preventDefault();
  if(notesSaveBusy||!can('bookings.write')||!notesBookingId)return;
  notesSaveBusy=true;
  const form=event.currentTarget;
  const button=$('#booking-notes-save');
  button.disabled=true;
  try{
    await api('/api/bookings/'+notesBookingId+'/operational-notes',{
      method:'PATCH',body:JSON.stringify({
        pickup_notes:form.elements.namedItem('pickup_notes').value,
        stay_notes:form.elements.namedItem('stay_notes').value
      })
    });
    $('#booking-notes-message').textContent='Notes saved. Booking prices and original invoices were not changed.';
    await load();
    $('#booking-notes-dialog').close();
  }catch(error){
    $('#booking-notes-message').textContent='Notes save not confirmed: '+error.message+
      '. Refresh the ledger before retrying if the connection was interrupted.';
  }finally{notesSaveBusy=false;button.disabled=false;}
};
/* The booking payment ledger supports idempotent request IDs.
   Keep the same ID when a network error leaves the outcome uncertain. */
let paymentBookingId=null,paymentBusy=false;
function paymentIntentKey(bookingId){return opaqueIntentKey('payment','payments.write',bookingId);}
function reviewedPaymentPaise(amount){
  const paise=draftPaise(amount);
  return paise!==null&&paise>0&&paise<=90071992547409?paise:null;
}
function distinctPaymentDraft(draft,saved){
  return Boolean(draft&&(draft.amount||draft.method)&&
    (draftPaise(draft.amount)!==saved.amount_paise||draft.method!==saved.method));
}
function hasPendingPayment(bookingId){
  try{return Boolean(localStorage.getItem(paymentIntentKey(bookingId)));}catch{return false;}
}
function updatePaymentRecovery(){
  $('#payment-recover').hidden=paymentBookingId===null||!hasPendingPayment(paymentBookingId);
}
function displayRoomBalance(booking){
  const food=Number(booking.restaurant_due_paise);
  $('#payment-title').textContent=food>0?'Record room payment':'Record payment received';
  $('#payment-current-due').textContent='Room due '+money(booking.due_paise)+
    (food>0?' · Food due '+money(food)+' is separate. Use the guest folio to collect both.':'');
}
function addPayment(b){
  if(!can('payments.write')||paymentBusy)return;
  if(pendingCombinedId(b.id)&&!hasPendingPayment(b.id)){
    alert('An earlier combined settlement is unconfirmed. Recover it in the guest folio before recording a new payment.');
    void showFolio(b);return;
  }
  paymentBookingId=b.id;
  const form=$('#booking-payment-form');
  form.reset();
  $('#payment-guest').textContent=b.guest_name;
  displayRoomBalance(b);
  $('#payment-message').textContent='';
  $('#payment-submit').disabled=b.status==='cancelled';
  updatePaymentRecovery();
  $('#booking-payment-dialog').showModal();
  if(hasPendingPayment(b.id))$('#payment-recover').focus();
  else form.elements.namedItem('amount').focus();
}
$('#payment-cancel').onclick=()=>{if(!paymentBusy)$('#booking-payment-dialog').close();};
$('#payment-close').onclick=()=>{if(!paymentBusy)$('#booking-payment-dialog').close();};
$('#booking-payment-dialog').addEventListener('cancel',event=>{if(paymentBusy)event.preventDefault();});
window.addEventListener('storage',event=>{
  if(event.key?.startsWith('fortledger.payment.pending.'))updatePaymentRecovery();
});
async function paymentAction(values){
  if(!can('payments.write')||paymentBookingId===null||paymentBusy)return;
  const bookingId=paymentBookingId;
  if(pendingCombinedId(bookingId)&&!hasPendingPayment(bookingId)){
    $('#payment-message').textContent='Recover the earlier combined settlement in the guest folio first.';return;
  }
  const form=$('#booking-payment-form'),button=$('#payment-submit'),message=$('#payment-message');
  const draft=values||Object.fromEntries(new FormData(form));
  const booking=bookings.find(b=>b.id===bookingId);
  if(!booking){message.textContent='Booking is no longer available. Reload and retry.';return;}
  if(values){
    const {amount,method}=values;
    if(reviewedPaymentPaise(amount)===null){
      message.textContent='Enter an amount of at least ₹0.01 with at most two decimal places.';return;
    }
    if(!['cash','upi','card','bank'].includes(method)){
      message.textContent='Choose a payment method.';return;
    }
  }
  paymentBusy=true;button.disabled=true;
  const fields=[...form.elements],oldDisabled=fields.map(f=>f.disabled);
  fields.forEach(f=>f.disabled=true);
  message.textContent='';
  let saved=false,recovered=false;
  try{
    const actorId=currentUser.id,key=paymentIntentKey(bookingId);
    const run=async()=>{
      let request_id=localStorage.getItem(key);
      if(request_id){
        const prior=await api('/api/bookings/'+bookingId+'/payments/request/'+encodeURIComponent(request_id));
        if(prior.payment){
          acknowledgeOpaqueIntent(key,request_id);
          const keepDraft=distinctPaymentDraft(draft,prior.payment);
          if(!keepDraft)form.reset();
          recovered=true;saved=true;
          message.textContent='Previous payment #'+prior.payment.id+' recovered: '+money(prior.payment.amount_paise)+
            ' via '+prior.payment.method.toUpperCase()+'. No new payment recorded.'+
            (keepDraft?' Your current draft was retained. Review and submit it separately.':'');
          return;
        }
        if(!values){
          message.textContent='No saved payment found for the pending reference. Review actual funds received and retry against the same reference.';
          return;
        }
      }else if(!values)return;
      if(localStorage.getItem(combinedIntentKey(bookingId))){
        message.textContent='Recover the combined settlement in the guest folio first.';return;
      }
      if(booking.status==='cancelled'){message.textContent='Cancelled bookings cannot receive a new payment.';return;}
      const {amount,method}=values;
      const paymentPaise=reviewedPaymentPaise(amount);
      const overpayment=paymentPaise>booking.due_paise;
      if(!confirm((request_id?'No saved payment found for the pending request. Retry with the same reference? ':'')+
        'Record '+money(reviewedPaymentPaise(amount))+' via '+method.toUpperCase()+
        ' for '+booking.guest_name+'? Accommodation outstanding: '+money(booking.due_paise)+
        (overpayment?' — excess '+money(paymentPaise-booking.due_paise)+
          '. Confirm this excess was actually received.':'. This records a received payment.')))return;
      if(!request_id)request_id=retainOpaqueIntent(key);
      message.textContent='Recording payment…';
      const receipt=await api('/api/bookings/'+bookingId+'/payments',{
        method:'POST',body:JSON.stringify({amount,method,request_id,
          expected_due_paise:booking.due_paise,expected_paid_paise:booking.paid_paise,
          expected_total_paise:booking.total_paise,acknowledge_overpayment:overpayment,expected_actor_id:actorId})
      });
      acknowledgeOpaqueIntent(key,request_id);saved=true;
      if(receipt.already_recorded){
        recovered=true;form.reset();
        message.textContent='Previous payment #'+receipt.id+' recovered. No new payment recorded.';
      }
    };
    await withOpaqueIntent(key,run,{readOnly:!values});
  }catch(error){
    message.textContent='Payment could not be confirmed: '+error.message+
      '. Check pending payment before retrying; do not enter another payment for these same funds.';
    if(error.httpStatus===409){
      // Refresh only reads data. Retain the request reference until a deliberate
      // retry or recovery; another delayed attempt may still be in flight.
      try{
        await load();
        const fresh=bookings.find(b=>b.id===bookingId);
        if(fresh)displayRoomBalance(fresh);
      }catch{/* No write when the review is stale. */}
    }
  }finally{
    paymentBusy=false;
    fields.forEach((f,i)=>f.disabled=oldDisabled[i]);
    button.disabled=booking.status==='cancelled';
    updatePaymentRecovery();
  }
  if(!saved)return;
  if(!recovered){paymentBookingId=null;$('#booking-payment-dialog').close();}
  try{await load();}
  catch(error){alert('Payment recorded, but refresh failed: '+error.message+' Reload to review the ledger.');return;}
  if(recovered&&paymentBookingId===bookingId){
    const fresh=bookings.find(b=>b.id===bookingId);
    if(fresh)displayRoomBalance(fresh);
  }
}
$('#booking-payment-form').onsubmit=event=>{
  event.preventDefault();
  return paymentAction(Object.fromEntries(new FormData(event.currentTarget)));
};
$('#payment-recover').onclick=()=>paymentAction(null);
async function showPayments(b){
  try{
    const [rows,refunds]=await Promise.all([
      api('/api/bookings/'+b.id+'/payments'),
      api('/api/bookings/'+b.id+'/refunds')
    ]);
    const payments=rows.length?rows.map(x=>'Payment #'+x.id+' · '+x.created_at+' · '+money(x.amount_paise)+' · '+(x.method==='unrecorded'?'METHOD NEEDS REVIEW':x.method||'METHOD NEEDS REVIEW')+
      (x.refunded_paise?' · Refunded '+money(x.refunded_paise):'')+
      (x.note?' · '+x.note:'')).join('\\n'):'No payments recorded.';
    const events=refunds.length?'\\n\\nREFUNDS (operator-recorded)\\n'+refunds.map(r=>
      'Refund #'+r.id+' / Payment #'+r.payment_id+' · '+money(r.amount_paise)+' · '+r.method+' · '+r.reason).join('\\n'):'';
    alert('Payment and refund ledger — '+b.guest_name+'\\n\\n'+payments+events);
  }catch(e){alert(e.message);}
}
async function recordPaymentRefund(b){
  try{
    const payments=await api('/api/bookings/'+b.id+'/payments');
    const eligible=payments.filter(p=>p.amount_paise>p.refunded_paise);
    if(!eligible.length){alert('No refundable payment remains for this booking.');return;}
    const choices=eligible.map(p=>'#'+p.id+' · Available '+money(p.amount_paise-p.refunded_paise)).join('\\n');
    const value=prompt('Select original payment ID to refund for '+b.guest_name+':\\n'+choices,eligible[0].id);
    if(value===null)return;
    const payment=eligible.find(p=>String(p.id)===value.trim());
    if(!payment){alert('Choose a listed payment ID.');return;}
    const requested=prompt('Refund amount in rupees (available '+money(payment.amount_paise-payment.refunded_paise)+')');
    if(requested===null)return;
    const amount=Number(requested);
    if(!Number.isFinite(amount)||amount<=0||Math.round(amount*100)>payment.amount_paise-payment.refunded_paise){
      alert('Refund must be a positive amount within the remaining original payment.');return;
    }
    const reason=prompt('Reason for recording this refund (required):');
    if(reason===null)return;
    if(reason.trim().length<3){alert('Provide a refund reason.');return;}
    const method=prompt('Refund method: cash, upi, card or bank','upi');
    if(method===null)return;
    if(!['cash','upi','card','bank'].includes(method.trim().toLowerCase())){alert('Choose a valid refund method.');return;}
    if(!confirm('Record a '+money(Math.round(amount*100))+' '+method+' refund for '+b.guest_name+'?\\nThis records the refund only; it does NOT transfer money.'))return;
    const request_id=crypto.randomUUID();
    await api('/api/bookings/'+b.id+'/payments/'+payment.id+'/refunds',{
      method:'POST',body:JSON.stringify({amount,reason:reason.trim(),method:method.trim().toLowerCase(),request_id})
    });
    await load();
    alert('Refund event recorded. Complete or verify the actual transfer separately.');
  }catch(error){alert(error.message);}
}

let selectedMenuCategory='all';
function renderMenuCategories(){
  const categories=$('#menu-categories'),available=[...new Set(menu.map(x=>x.category))].sort((a,b)=>a.localeCompare(b));
  if(selectedMenuCategory!=='all'&&!available.includes(selectedMenuCategory))selectedMenuCategory='all';
  categories.replaceChildren();
  for(const category of ['all',...available]){
    const chip=label('button',category==='all'?'All items':category,'secondary');
    chip.type='button';chip.classList.add('pos-category');
    chip.setAttribute('aria-pressed',String(selectedMenuCategory===category));
    chip.onclick=()=>{selectedMenuCategory=category;renderMenu();};
    categories.append(chip);
  }
}
function refreshRestaurantGuestPicker(){
  const guest=$('#restaurant-guest'),old=guest.value;guest.replaceChildren();
  guest.add(new Option('Choose a checked-in guest',''));
  for(const b of bookings.filter(x=>x.status==='checked_in')){
    const option=label('option',b.guest_name+' · '+(b.assigned_room||b.category)+' · #'+b.id);option.value=b.id;guest.append(option);
  }
  guest.add(new Option('Manual room / guest entry','manual'));
  if([...guest.options].some(x=>x.value===old))guest.value=old;
  updateManualRoomFields();
}
function renderRestaurantTablePicker(){
  const picker=$('#restaurant-table'),before=picker.value;
  picker.replaceChildren();
  const walkin=label('option','Walk-in / no table');walkin.value='';picker.append(walkin);
  for(const table of restaurantTables){
    const option=label('option',table.label);option.value=String(table.id);picker.append(option);
  }
  if([...picker.options].some(x=>x.value===before))picker.value=before;
}
function renderMenu(){
  renderMenuCategories();
  const list=$('#menu-items');list.replaceChildren();
  const query=$('#menu-search').value.trim().toLocaleLowerCase();
  const matching=menu.filter(x=>(selectedMenuCategory==='all'||x.category===selectedMenuCategory)&&
    (x.name+' '+x.category).toLocaleLowerCase().includes(query));
  $('#menu-result-count').textContent=matching.length+' of '+menu.length+' items';
  for(const item of matching){
    const row=label('div',undefined,'menu-item');
    const details=label('div');details.append(label('strong',item.name),label('small',item.category+' · '+money(item.price_paise)));
    const add=label('button','+ Add','secondary');add.type='button';
    add.setAttribute('aria-label','Add '+item.name+' to bill');
    add.onclick=()=>{
      if(pendingRestaurantBill){
        $('#restaurant-message').textContent='The previous bill save has an uncertain outcome. Retry the original request before editing or starting another bill.';
        return;
      }
      const existing=cart.find(x=>x.menu_item_id===item.id);
      if(existing){if(existing.quantity>=100)return;existing.quantity++;}
      else cart.push({menu_item_id:item.id,quantity:1});
      $('#restaurant-saved-actions').hidden=true;
      renderCart();
    };
    if(can('restaurant.write'))row.append(details,add);else row.append(details);
    list.append(row);
  }
  if(!list.children.length)list.append(label('p',menu.length?'No matching menu items. Clear the search or select All items.':'No menu items found. Import a CSV to start.','muted'));
}
let restaurantReviewOpen=false,restaurantReviewedRates=null;
function restaurantPriceDrift(){
  if(!restaurantReviewOpen||!restaurantReviewedRates)return false;
  return cart.some(entry=>{
    const item=menu.find(x=>x.id===entry.menu_item_id);
    const reviewed=restaurantReviewedRates.get(entry.menu_item_id);
    return !item||!reviewed||reviewed.price_paise!==item.price_paise||
      reviewed.tax_rate!==item.tax_rate;
  });
}
function restaurantBillDraft(){
  const method=$('#restaurant-method').value;
  if(!method)throw new Error('Choose how to handle this bill before reviewing.');
  if(!cart.length||cart.length>50)throw new Error('Add 1–50 menu lines before saving');
  const items=cart.map(x=>{
    const item=menu.find(y=>y.id===x.menu_item_id);
    if(!item)throw new Error('Menu item no longer available; refresh and review the bill');
    return {menu_item_id:x.menu_item_id,quantity:x.quantity,
      unit_price_paise:item.price_paise,tax_rate:item.tax_rate};
  });
  const manual=method==='room'&&$('#restaurant-guest').value==='manual';
  const table_id=$('#restaurant-table').value;
  const body={payment_method:method,items,
    ...(table_id?{table_id:Number(table_id)}:{}),
    booking_id:method==='room'&&!manual?Number($('#restaurant-guest').value):undefined};
  if(manual){
    body.manual_room=$('#manual-room-number').value.trim();
    body.manual_guest=$('#manual-room-guest').value.trim();
    if(!body.manual_room||!body.manual_guest)throw new Error('Enter room identifier and guest name for manual review.');
  }
  if(method==='room'&&!manual&&!body.booking_id)
    throw new Error('Choose a checked-in guest or manual entry.');
  return body;
}
function renderRestaurantReview(){
  const review=$('#restaurant-review');
  review.hidden=!restaurantReviewOpen;
  $('#review-restaurant-bill').hidden=restaurantReviewOpen;
  $('#edit-restaurant-bill').hidden=!restaurantReviewOpen;
  $('#save-restaurant-bill').hidden=!restaurantReviewOpen;
  const unavailable=cart.some(entry=>!menu.some(item=>item.id===entry.menu_item_id));
  const priceDrift=!pendingRestaurantBill&&restaurantPriceDrift();
  $('#save-restaurant-bill').disabled=restaurantBillSubmitting||
    (!pendingRestaurantBill&&(!cart.length||priceDrift||unavailable));
  if(priceDrift)$('#restaurant-message').textContent=
    'Menu availability, price or GST changed after review. Continue editing, then review the latest prices before saving.';
  if(!restaurantReviewOpen)return;
  const list=$('#restaurant-review-items');list.replaceChildren();
  let total=0,tax=0;
  for(const entry of cart){
    const item=pendingRestaurantBill?restaurantReviewedRates?.get(entry.menu_item_id):
      menu.find(x=>x.id===entry.menu_item_id);
    if(!item){
      list.append(label('p','Menu item #'+entry.menu_item_id+
        ' is no longer available. Continue editing and remove it before saving.','muted'));
      continue;
    }
    const line=item.price_paise*entry.quantity;
    const taxable=Math.round(line*100/(100+item.tax_rate));
    total+=line;tax+=line-taxable;
    const row=label('div',undefined,'menu-item');
    const detail=label('div');
    detail.append(label('strong',item.name+' × '+entry.quantity),
      label('small',money(item.price_paise)+' per item · '+item.tax_rate+'% included tax'));
    row.append(detail,label('strong',money(line)));
    list.append(row);
  }
  const method=$('#restaurant-method').value;
  const choice=$('#restaurant-guest');
  const recipient=method==='room'?(choice.value==='manual'?
    $('#manual-room-guest').value.trim()+' / '+$('#manual-room-number').value.trim():
    choice.selectedOptions[0]?.textContent||'No checked-in guest'):'Walk-in bill';
  $('#restaurant-review-payment').textContent=
    'Payment: '+(method==='room'?'Charge to room':'Record '+method.toUpperCase()+' received')+
    ' · '+recipient+
    ($('#restaurant-table').value?' · Table '+($('#restaurant-table').selectedOptions[0]?.textContent||''):'');
  $('#restaurant-review-total').textContent=
    'Bill total '+money(total)+' · Inclusive tax '+money(tax)+
    ' · '+cart.reduce((n,x)=>n+x.quantity,0)+' items';
}
function renderCart(){
  const list=$('#cart-items');list.replaceChildren();
  for(const entry of cart){
    const item=menu.find(x=>x.id===entry.menu_item_id);
    if(!item){
      const unavailable=label('div',undefined,'cart-row');
      unavailable.append(label('span','Item #'+entry.menu_item_id+
        ' is unavailable · '+entry.quantity+' portion(s). Remove to continue.'));
      const remove=label('button','Remove unavailable item','secondary');
      remove.type='button';remove.disabled=Boolean(pendingRestaurantBill);
      remove.setAttribute('aria-label','Remove unavailable menu item #'+entry.menu_item_id);
      remove.onclick=()=>{
        if(pendingRestaurantBill)return;
        cart=cart.filter(x=>x!==entry);renderCart();
      };
      unavailable.append(remove);list.append(unavailable);continue;
    }
    const row=label('div',undefined,'cart-row');
    const text=label('span',item.name+' · '+money(item.price_paise));
    const controls=label('div',undefined,'cart-actions');
    const minus=label('button','−','secondary');minus.type='button';
    minus.disabled=Boolean(pendingRestaurantBill);
    minus.setAttribute('aria-label','Remove one '+item.name);
    minus.onclick=()=>{if(pendingRestaurantBill)return;entry.quantity--;if(entry.quantity<1)cart=cart.filter(x=>x!==entry);renderCart();};
    const count=label('strong',String(entry.quantity));count.setAttribute('aria-label',entry.quantity+' portions');
    const plus=label('button','+','secondary');plus.type='button';
    plus.setAttribute('aria-label','Add one '+item.name);
    plus.disabled=entry.quantity>=100||Boolean(pendingRestaurantBill);
    plus.onclick=()=>{if(pendingRestaurantBill)return;if(entry.quantity<100)entry.quantity++;renderCart();};
    const remove=label('button','Remove','secondary');remove.type='button';
    remove.disabled=Boolean(pendingRestaurantBill);
    remove.setAttribute('aria-label','Remove '+item.name+' from bill');
    remove.onclick=()=>{
      if(pendingRestaurantBill)return;
      cart=cart.filter(x=>x!==entry);renderCart();
    };
    controls.append(minus,count,plus,remove);row.append(text,controls);list.append(row);
  }
  if(!cart.length)list.append(label('p','Select a menu item to begin.','muted'));
  const total=cart.reduce((sum,x)=>sum+(menu.find(y=>y.id===x.menu_item_id)?.price_paise||0)*x.quantity,0);
  const quantity=cart.reduce((sum,x)=>sum+x.quantity,0);
  $('#cart-count').textContent=quantity+' item'+(quantity===1?'':'s');
  $('#clear-restaurant-cart').disabled=!cart.length||Boolean(pendingRestaurantBill);
  const unavailable=cart.some(entry=>!menu.some(item=>item.id===entry.menu_item_id));
  $('#cart-total').textContent=unavailable?
    'Bill needs review · available items subtotal '+money(total):
    'Total (inclusive) '+money(total);
  updateRestaurantMobileCart(total,quantity);
  renderRestaurantReview();
}
// One focused cashier workspace, with an accessible mobile cart overlay.
let restaurantWorkspaceTab='new',restaurantCartOpen=false,lastSavedRestaurantBill=null;
function renderRestaurantWorkspaceTab(){
  const cashier=currentUser?.role==='cashier'&&!currentUser?.unsecured_fixture;
  const showingDraft=!cashier||restaurantWorkspaceTab==='new';
  $('#restaurant-editor-anchor').hidden=!showingDraft;
  $('#restaurant-pos-editor').hidden=!showingDraft;
  $('#restaurant-history-section').hidden=cashier&&restaurantWorkspaceTab!=='history';
  for(const [id,tab] of [['restaurant-jump-new','new'],['restaurant-jump-history','history']])
    $('#'+id).setAttribute('aria-pressed',String(restaurantWorkspaceTab===tab));
  if($('#restaurant').hidden||!cashier||restaurantWorkspaceTab!=='new')restaurantCartOpen=false;
  const modal=restaurantCartOpen&&window.matchMedia('(max-width:700px)').matches;
  const panel=$('#restaurant-bill-panel');
  panel.dataset.open=String(modal);
  if(modal){panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');}
  else{panel.removeAttribute('role');panel.removeAttribute('aria-modal');}
  $('#restaurant-mobile-cart').setAttribute('aria-expanded',String(modal));
  document.body.classList.toggle('restaurant-cart-open',modal);
  updateRestaurantMobileCart();
}
function updateRestaurantMobileCart(total=null,quantity=null){
  const count=quantity??cart.reduce((n,x)=>n+x.quantity,0);
  const amount=total??cart.reduce((sum,x)=>
    sum+(menu.find(y=>y.id===x.menu_item_id)?.price_paise||0)*x.quantity,0);
  const trigger=$('#restaurant-mobile-cart');
  trigger.textContent='View bill · '+count+' item'+(count===1?'':'s')+' · '+money(amount);
  trigger.hidden=!currentUser||currentUser.role!=='cashier'||
    restaurantWorkspaceTab!=='new';
}
function closeRestaurantMobileCart(){
  if(!restaurantCartOpen)return;
  restaurantCartOpen=false;
  renderRestaurantWorkspaceTab();
  $('#restaurant-mobile-cart').focus({preventScroll:true});
}
$('#restaurant-mobile-cart').onclick=()=>{
  restaurantCartOpen=true;renderRestaurantWorkspaceTab();
  $('#restaurant-mobile-cart-close').focus({preventScroll:true});
};
$('#restaurant-mobile-cart-close').onclick=closeRestaurantMobileCart;
document.addEventListener('keydown',event=>{
  if(!restaurantCartOpen||!window.matchMedia('(max-width:700px)').matches)return;
  if(event.key==='Escape'){
    event.preventDefault();closeRestaurantMobileCart();return;
  }
  if(event.key!=='Tab')return;
  const focusable=[...$('#restaurant-bill-panel').querySelectorAll(
    'button:not([disabled]):not([hidden]), input:not([disabled]), select:not([disabled]), a[href]')]
    .filter(node=>node.getClientRects().length>0);
  if(!focusable.length)return;
  if(event.shiftKey&&document.activeElement===focusable[0]){
    event.preventDefault();focusable.at(-1).focus();
  }else if(!event.shiftKey&&document.activeElement===focusable.at(-1)){
    event.preventDefault();focusable[0].focus();
  }
});
let restaurantHistoryLimit=15,restaurantBillFilter='all';
function restaurantBillStatus(bill){
  if(bill.payment_method!=='room')return {key:'paid',text:'Paid · '+bill.payment_method.toUpperCase()};
  if(bill.booking_id===null)return {key:'unmatched',text:'Needs guest linking'};
  if(bill.settlement_method)return {key:'paid',text:'Settled · '+bill.settlement_method.toUpperCase()};
  return {key:'unpaid',text:'Room balance due'};
}
// Shared cashier print action for both saved-bill history and post-save workspace.
// Transport success is NOT physical paper acceptance; never retry automatically.
const activeReceiptPrints=new Set();
async function sendSavedReceiptToLan(billId,refreshState=async()=>{}){
  if(activeReceiptPrints.has(billId))return false;
  activeReceiptPrints.add(billId);
  try{return await printReviewedReceipt(billId,refreshState);}
  finally{activeReceiptPrints.delete(billId);}
}
async function printReviewedReceipt(billId,refreshState){
  try{
    const config=await api('/api/printer/status');
    if(!config.configured){
      alert('Ethernet printer is not configured. Ask the owner to set its LAN IP under My profile → Ethernet receipt printer.');
      return false;
    }
  }catch(error){alert('Cannot check Ethernet printer: '+error.message);return false;}
  if(!confirm('Send saved bill #'+billId+' to the Ethernet receipt printer? Confirm the paper after sending.'))return false;
  try{
    const sent=await api('/api/restaurant/bills/'+billId+'/print',
      {method:'POST',body:JSON.stringify({reprint:false})});
    await refreshState();
    alert(sent.notice||'Sent to printer connection; physical paper is not verified.');
    return true;
  }catch(error){
    await refreshState();
    if(!/Previously attempted/.test(error.message)){
      alert('Printer delivery is not confirmed: '+error.message+
        '. Inspect the paper and print status before trying again.');
      return false;
    }
    if(!confirm('This receipt was already attempted. Inspect physical paper to prevent a duplicate, then explicitly confirm a reprint?'))return false;
    try{
      const retried=await api('/api/restaurant/bills/'+billId+'/print',
        {method:'POST',body:JSON.stringify({reprint:true})});
      await refreshState();
      alert(retried.notice||'Reprint attempted. Inspect physical paper.');
      return true;
    }catch(next){await refreshState();alert('Reprint is not confirmed: '+next.message);return false;}
  }
}

function restaurantBillTime(stamp){
  const instant=new Date(String(stamp||'').replace(' ','T')+'Z');
  if(!Number.isFinite(instant.getTime()))return 'Saved time unavailable';
  return new Intl.DateTimeFormat('en-IN',{
    timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric',
    hour:'2-digit',minute:'2-digit',hour12:true
  }).format(instant)+' IST';
}
function renderRestaurantOverview(){
  // All four management figures use the same host-dated ledger snapshot as
  // Cashbook, not another browser calculation over possibly stale receipt rows.
  const report=can('finance.read')?financeDeskReport:null;
  $('#restaurant-today-bills').textContent=report?String(report.restaurant_bills_created_count):'—';
  $('#restaurant-today-collected').textContent=report?money(report.restaurant_received_paise):'—';
  $('#restaurant-room-unpaid').textContent=report?String(report.current_unpaid_room_charges.count):'—';
  $('#restaurant-room-unmatched').textContent=report?String(report.current_unmatched_room_charges.count):'—';
}
function showRestaurantReceipt(id){
  const href='/api/restaurant/bills/'+encodeURIComponent(id)+'/receipt';
  window.open(href,'_blank','noopener');
}
function restaurantCorrectionReviewPanel(bill){
  const panel=label('details',undefined,'restaurant-correction-review');
  panel.append(label('summary','Correction cases · original receipt protected'),
    label('p','Record an internal review case, not a refund, GST credit note, revised receipt or change to the guest folio.','muted'));
  const choices=[];
  (bill.items||[]).forEach((item,index)=>{
    const row=label('div',undefined,'restaurant-correction-line');
    const name=label('label');
    const box=label('input');box.type='checkbox';box.value=String(index);
    name.append(box,document.createTextNode(' '+item.name+' · '+money(item.unit_price_paise)+
      ' × '+item.quantity));
    const qtyLabel=label('label','Quantity to review ');
    const qty=label('input');qty.type='number';qty.min='1';qty.max=String(item.quantity);
    qty.step='1';qty.value=String(item.quantity);
    qty.setAttribute('aria-label','Quantity to review: '+item.name);
    qtyLabel.append(qty);row.append(name,qtyLabel);panel.append(row);
    choices.push({index,box,qty});
  });
  const reasonLabel=label('label','Reason for correction review');
  const reason=label('textarea');reason.maxLength=300;reason.rows=2;
  reason.placeholder='Describe the incorrect saved quantity, charge or service (10+ characters)';
  reasonLabel.append(reason);panel.append(reasonLabel);
  const controls=label('div',undefined,'restaurant-history-actions');
  const estimate=label('button','Calculate impact','secondary');estimate.type='button';
  const submit=label('button','Record case for owner review','primary');submit.type='button';submit.hidden=true;
  const recover=label('button','Check earlier case','secondary');recover.type='button';recover.hidden=true;
  const acknowledge=label('button','Acknowledge recovered case','secondary');acknowledge.type='button';acknowledge.hidden=true;
  controls.append(estimate,submit,recover,acknowledge);panel.append(controls);
  const outcome=label('div',undefined,'restaurant-correction-result');
  outcome.setAttribute('role','status');outcome.setAttribute('aria-live','polite');panel.append(outcome);
  const history=label('div',undefined,'restaurant-correction-case-history');
  const reload=label('button','View correction case history','secondary');reload.type='button';
  panel.append(reload,history);
  const actorId=currentUser.id,key=opaqueIntentKey('restaurant-correction','restaurant.correction.request',bill.id);
  let pendingCase=null,checkedMissing=null,recoveredCase=null,busy=false;
  const fields=[reason,...choices.flatMap(({box,qty})=>[box,qty])];
  const checkActor=()=>{
    if(currentUser?.id!==actorId||!can('restaurant.correction.request'))
      throw new Error('Signed-in operator changed; reopen this receipt before continuing.');
  };
  const pendingReference=()=>localStorage.getItem(key);
  const updateControls=()=>{
    const reference=pendingReference();
    const unresolved=Boolean(reference&&reference!==checkedMissing);
    for(const field of fields)field.disabled=busy||unresolved;
    estimate.disabled=busy||unresolved;
    submit.disabled=busy||unresolved;
    recover.hidden=!reference||Boolean(recoveredCase);
    recover.disabled=busy;
    acknowledge.hidden=!recoveredCase;acknowledge.disabled=busy;
  };
  const invalidate=()=>{
    pendingCase=null;submit.hidden=true;
    if(!pendingReference())outcome.replaceChildren();
  };
  reason.addEventListener('input',invalidate);
  for(const {box,qty} of choices){box.addEventListener('change',invalidate);qty.addEventListener('input',invalidate);}
  const loadCases=async()=>{
    reload.disabled=true;history.replaceChildren();
    try{
      const cases=await api('/api/restaurant/bills/'+bill.id+'/correction-cases');
      if(!cases.length)history.append(label('p','No correction cases recorded for this receipt.','muted'));
      for(const entry of cases){
        const card=label('div',undefined,'restaurant-correction-case-card');
        card.append(label('strong','Case #'+entry.id+' · '+entry.status.replaceAll('_',' ')),
          label('p','Proposed '+money(entry.proposal.proposed_gross_paise)+
            ' including historic tax '+money(entry.proposal.proposed_tax_paise)+' · '+entry.proposal.reason));
        card.append(label('small','Submitted by '+entry.actor_username+' · '+entry.created_at+' UTC'));
        if(entry.review){
          card.append(label('p','Owner decision: '+entry.review.disposition.replaceAll('_',' ')+
            ' · '+entry.review.note));
        }else if(currentUser?.role==='owner'){
          const decisionLabel=label('label','Owner decision ');
          const decision=label('select');
          for(const [value,name] of [['needs_accountant','Escalate for accountant review'],
            ['dismissed','Dismiss request (no adjustment)']]){
            const option=label('option',name);option.value=value;decision.append(option);
          }
          decisionLabel.append(decision);
          const noteLabel=label('label','Decision reason ');
          const note=label('textarea');note.rows=2;note.maxLength=300;
          note.placeholder='Explain the disposition (10–300 characters)';
          noteLabel.append(note);
          const record=label('button','Record owner decision','secondary');record.type='button';
          let intent=null;
          const clear=()=>{intent=null;};
          note.addEventListener('input',clear);decision.addEventListener('change',clear);
          const feedback=label('p',undefined,'muted');feedback.setAttribute('role','status');
          record.onclick=async()=>{
            if(!intent)intent={request_id:crypto.randomUUID(),disposition:decision.value,note:note.value};
            record.disabled=true;feedback.textContent='';
            try{
              await api('/api/restaurant/correction-cases/'+entry.id+'/review',
                {method:'POST',body:JSON.stringify(intent)});
              feedback.textContent='Owner decision recorded. No ledger or GST adjustment made.';
              await loadCases();
            }catch(error){
              feedback.textContent='Review not confirmed: '+error.message+
                '. Retry unchanged details with the same request ID; do not create a second decision.';
            }finally{record.disabled=false;}
          };
          card.append(decisionLabel,noteLabel,record,feedback);
        }
        history.append(card);
      }
    }catch(error){history.append(label('p','Case history unavailable: '+error.message,'muted'));}
    finally{reload.disabled=false;}
  };
  reload.onclick=loadCases;
  const lookup=reference=>api('/api/restaurant/correction-cases/request/'+encodeURIComponent(reference)+
    '?bill_id='+encodeURIComponent(bill.id),{cache:'no-store'});
  const showRecovered=(entry,reference)=>{
    if(!entry||entry.bill_id!==bill.id||entry.actor_id!==actorId||entry.request_id!==reference)
      throw new Error('The original correction case could not be verified.');
    recoveredCase={entry,reference};checkedMissing=null;pendingCase=null;submit.hidden=true;
    outcome.replaceChildren(label('strong','Previous case #'+entry.id+' recovered. No new case recorded.'),
      label('p',entry.proposal.reason+' · Proposed '+money(entry.proposal.proposed_gross_paise)),
      label('p','Review the original case below, then acknowledge it before starting a separate correction.'));
  };
  const inspectPending=async()=>{
    const reference=pendingReference();
    if(!reference){checkedMissing=null;recoveredCase=null;return;}
    checkActor();
    const result=await lookup(reference);
    if(result.recorded===true){
      showRecovered(result.case,reference);
      await loadCases();
    }else if(result.recorded===false){
      checkedMissing=reference;recoveredCase=null;pendingCase=null;submit.hidden=true;
      outcome.replaceChildren(label('p','No saved case was found. Re-enter the original reason and quantities, calculate impact and explicitly retry using the same reference.'));
    }else throw new Error('Earlier case lookup could not be verified.');
  };
  const showUncertain=error=>{
    outcome.replaceChildren(label('p','Case save not confirmed: '+error.message+
      '. Check earlier case before submitting another correction.','error'));
    pendingCase=null;submit.hidden=true;checkedMissing=null;recoveredCase=null;
  };
  const runBusy=async run=>{
    if(busy)return;busy=true;
    try{updateControls();await run();}
    catch(error){showUncertain(error);}
    finally{busy=false;try{updateControls();}catch(error){estimate.disabled=true;submit.disabled=true;showUncertain(error);}}
  };
  recover.onclick=()=>runBusy(()=>withOpaqueIntent(key,inspectPending,{readOnly:true}));
  panel.addEventListener('toggle',()=>{
    if(panel.open)void runBusy(async()=>{
      if(pendingReference())await withOpaqueIntent(key,inspectPending,{readOnly:true});
    });
  });
  acknowledge.onclick=()=>runBusy(()=>withOpaqueIntent(key,async()=>{
    checkActor();
    const known=recoveredCase;
    if(!known||pendingReference()!==known.reference){
      await inspectPending();return;
    }
    acknowledgeOpaqueIntent(key,known.reference);
    recoveredCase=null;checkedMissing=null;reason.value='';
    for(const {box,qty,index} of choices){box.checked=false;qty.value=String(bill.items[index].quantity);}
    outcome.replaceChildren(label('p','Previous case #'+known.entry.id+' acknowledged. You may review a separate correction.'));
  }));
  estimate.onclick=()=>runBusy(async()=>{
    checkActor();
    const reference=pendingReference();
    if(reference&&reference!==checkedMissing){
      await withOpaqueIntent(key,inspectPending,{readOnly:true});return;
    }
    const lines=choices.filter(entry=>entry.box.checked)
      .map(entry=>({line_index:entry.index,quantity:Number(entry.qty.value)}));
    outcome.replaceChildren();submit.hidden=true;pendingCase=null;
    try{
      const intent={reason:reason.value,lines};
      const result=await api('/api/restaurant/bills/'+bill.id+'/correction-preview',
        {method:'POST',body:JSON.stringify(intent)});
      pendingCase={intent,reference};
      outcome.append(label('strong','Estimated correction: '+money(result.proposed_gross_paise)),
        label('p','Historic tax component: '+money(result.proposed_tax_paise)+
          ' · unchanged original receipt: '+money(result.source_total_paise)));
      if(reference)outcome.append(label('p','Retry the original unconfirmed case using its existing reference.'));
      outcome.append(label('p','Recording a case only creates an internal review request; it cannot issue a tax credit or transfer money.','muted'));
      for(const blocker of result.blockers)outcome.append(label('p','• '+blocker,'muted'));
      submit.hidden=false;
    }catch(error){outcome.append(label('p',error.message,'error'));}
  });
  submit.onclick=()=>runBusy(()=>withOpaqueIntent(key,async()=>{
    checkActor();
    const reviewed=pendingCase;
    if(!reviewed)return;
    let reference=pendingReference();
    if(reference!==reviewed.reference){
      pendingCase=null;submit.hidden=true;
      if(reference)await inspectPending();
      else outcome.replaceChildren(label('p','The earlier case changed in another tab. Calculate impact again before recording.'));
      return;
    }
    if(reference){
      const prior=await lookup(reference);
      if(prior.recorded===true){showRecovered(prior.case,reference);await loadCases();return;}
      if(prior.recorded!==false)throw new Error('Earlier case lookup could not be verified.');
      if(!confirm('No saved case was found. Confirm these are the original reason and quantities and retry using the same reference?'))return;
    }else reference=retainOpaqueIntent(key);
    let saved;
    try{
      saved=await api('/api/restaurant/bills/'+bill.id+'/correction-cases',
        {method:'POST',body:JSON.stringify({...reviewed.intent,request_id:reference,expected_actor_id:actorId})});
    }catch(error){
      const prior=await lookup(reference);
      if(prior.recorded!==true)throw error;
      showRecovered(prior.case,reference);await loadCases();return;
    }
    if(saved.already_recorded){showRecovered(saved,reference);await loadCases();return;}
    if(saved.bill_id!==bill.id||saved.actor_id!==actorId||saved.request_id!==reference||!Number.isSafeInteger(saved.id))
      throw new Error('Correction response could not be verified.');
    acknowledgeOpaqueIntent(key,reference);
    checkedMissing=null;pendingCase=null;submit.hidden=true;
    outcome.append(label('p','Case #'+saved.id+' recorded for owner review. No saved bill, payment or GST amount was changed.'));
    await loadCases();
  }));
  try{updateControls();}catch(error){estimate.disabled=true;submit.disabled=true;showUncertain(error);}
  return panel;
}
function renderRestaurantHistory(){
  renderRestaurantOverview();
  const list=$('#restaurant-history');list.replaceChildren();
  for(const button of $('#restaurant-history-filters').querySelectorAll('[data-bill-filter]')){
    button.setAttribute('aria-pressed',String(button.dataset.billFilter===restaurantBillFilter));
  }
  const rawQuery=$('#restaurant-history-search').value.trim();
  const exactBillId=/^#\d+$/.test(rawQuery)?Number(rawQuery.slice(1)):null;
  const query=rawQuery.toLocaleLowerCase().replace(/^#/,'');
  const matched=restaurantBills.filter(bill=>{
    if(exactBillId!==null&&bill.id!==exactBillId)return false;
    const status=restaurantBillStatus(bill).key;
    if(restaurantBillFilter==='unpaid'&&status!=='unpaid')return false;
    if(restaurantBillFilter==='paid'&&status!=='paid')return false;
    if(restaurantBillFilter==='unmatched'&&status!=='unmatched')return false;
    return [String(bill.id),bill.payment_method,bill.table_label||'',bill.manual_room||'',bill.manual_guest||'',
      bill.booking_id==null?'':String(bill.booking_id),
      ...(bill.items||[]).map(x=>x.name)]
      .some(value=>String(value).toLocaleLowerCase().includes(query));
  });
  $('#restaurant-history-count').textContent=matched.length+' of '+restaurantBills.length+' saved bills'+
    (query?' matching search':'');
  const more=$('#restaurant-history-more');
  more.hidden=matched.length<=restaurantHistoryLimit;
  for(const bill of matched.slice(0,restaurantHistoryLimit)){
    const status=restaurantBillStatus(bill);
    const article=label('article',undefined,'restaurant-history-card');
    article.id='restaurant-bill-'+bill.id;
    const top=label('div',undefined,'restaurant-history-main');
    const identity=label('div',undefined,'restaurant-history-identity');
    identity.append(label('strong','Bill #'+bill.id),
      label('small',restaurantBillTime(bill.created_at)));
    const badge=label('span',status.text,'restaurant-history-status');
    badge.dataset.status=status.key;
    const amount=label('strong',money(bill.total_paise),'restaurant-history-amount');
    top.append(identity,badge,amount);
    article.append(top);
    if(bill.table_label)article.append(label('p','Dining table: '+bill.table_label,'restaurant-history-target'));
    if(bill.payment_method==='room'){
      const target=label('p',bill.booking_id==null?
        'Guest / room: '+(bill.manual_guest||'Unverified')+' · '+(bill.manual_room||'Unknown'):
        'Booking #'+bill.booking_id,'restaurant-history-target');
      article.append(target);
    }
    const expand=label('details',undefined,'restaurant-history-details');
    const summary=label('summary','View '+(bill.items||[]).length+' bill line'+
      ((bill.items||[]).length===1?'':'s')+' · tax included '+money(bill.tax_paise));
    expand.append(summary);
    const itemList=label('div',undefined,'restaurant-history-items');
    for(const line of bill.items||[]){
      const item=label('div',undefined,'restaurant-history-item');
      item.append(label('span',line.name+' × '+line.quantity+
        ' · '+money(line.unit_price_paise)+' each'),
        label('strong',money(line.total_paise)));
      itemList.append(item);
    }
    expand.append(itemList);
    article.append(expand);
    const actions=label('div',undefined,'restaurant-history-actions');
    const print=label('button','View receipt','secondary');print.type='button';
    print.onclick=()=>showRestaurantReceipt(bill.id);
    actions.append(print);
    // Only the cashier role is authorized to send an Epson LAN print job.
    // Managers retain receipt inspection but must never see an action that 403s.
    if(can('restaurant.pos')&&isRestaurantCashier()){
      const printState=label('p','Printer attempt not checked.','restaurant-print-state');
      printState.setAttribute('role','status');
      printState.setAttribute('aria-live','polite');
      const check=label('button','Check printer status','secondary');
      check.type='button';
      const refreshPrintStatus=async()=>{
        check.disabled=true;
        try{
          const result=await api('/api/restaurant/bills/'+bill.id+'/print-status');
          const job=result.status;
          const attempts=job?.attempts||0;
          const message=!job?'No recorded Epson LAN attempt. Browser receipts are not tracked here.':
            job.state==='sent_unverified'?'Sent to printer connection '+attempts+' time(s); physical paper NOT verified. Inspect paper before any reprint.':
            job.state==='sending'?'Printer send in progress or interrupted. Inspect paper; do not retry blindly.':
            job.state==='uncertain'?'Print delivery uncertain after '+attempts+' attempt(s). Inspect physical paper before reprint.':
            'Printer status unknown; inspect physical paper.';
          printState.textContent=message;
        }catch(error){printState.textContent='Printer status unavailable: '+error.message;}
        finally{check.disabled=false;}
      };
      check.onclick=refreshPrintStatus;
      const lan=label('button','LAN Print','secondary');lan.type='button';
      lan.onclick=()=>sendSavedReceiptToLan(bill.id,refreshPrintStatus);
      actions.append(check,lan);
      article.append(printState);
    }
    if(status.key==='unmatched'){
      const link=label('button','Link to guest','secondary');link.type='button';
      link.onclick=()=>linkPendingCharge(bill);
      actions.append(link);
    }
    article.append(actions);
    if(can('restaurant.correction.preview')&&['owner','manager'].includes(currentUser?.role))
      article.append(restaurantCorrectionReviewPanel(bill));
    list.append(article);
  }
  if(!matched.length)list.append(label('p',restaurantBills.length?
    'No bills match these filters. Try All bills or clear the search.':
    'No restaurant bills yet. Prepare a new bill above.','muted'));
}
$('#restaurant-history-search').oninput=()=>{restaurantHistoryLimit=15;renderRestaurantHistory();};
for(const button of $('#restaurant-history-filters').querySelectorAll('[data-bill-filter]')){
  button.onclick=()=>{
    restaurantBillFilter=button.dataset.billFilter;
    restaurantHistoryLimit=15;
    renderRestaurantHistory();
  };
}
$('#restaurant-jump-new').onclick=()=>{
  restaurantWorkspaceTab='new';$('#restaurant-saved-actions').hidden=true;
  renderRestaurantWorkspaceTab();$('#menu-search').focus({preventScroll:true});
};
$('#restaurant-jump-history').onclick=()=>{
  restaurantWorkspaceTab='history';renderRestaurantWorkspaceTab();
  $('#restaurant-history-search').focus({preventScroll:true});
};
$('#restaurant-jump-menu').onclick=()=>workspaceNavigator.navigate('profile');
$('#restaurant-history-more').onclick=()=>{restaurantHistoryLimit+=20;renderRestaurantHistory();};
$('#restaurant-reconciliation-download').onclick=async()=>{
  if(!can('finance.read'))return;
  const day=$('#restaurant-reconciliation-date').value;
  const status=$('#restaurant-reconciliation-message');
  const button=$('#restaurant-reconciliation-download');
  if(!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day)){
    status.textContent='Choose a valid hotel business date first.';return;
  }
  status.textContent='Preparing read-only restaurant event export…';
  button.disabled=true;
  try{
    const response=await fetch('/api/finance/restaurant/reconciliation.csv?date='+
      encodeURIComponent(day),{cache:'no-store',headers:{Accept:'text/csv'}});
    if(!response.ok){
      let message='Export unavailable';
      try{message=(await response.json()).error||message;}catch{}
      throw new Error(message);
    }
    if(!response.headers.get('Content-Type')?.includes('text/csv'))
      throw new Error('Server did not return a restaurant CSV');
    const blob=await response.blob();
    const url=URL.createObjectURL(blob);
    try{
      const link=document.createElement('a');
      link.href=url;link.download='fortledger-restaurant-'+day+'.csv';
      document.body.append(link);link.click();link.remove();
    }finally{setTimeout(()=>URL.revokeObjectURL(url),2000);}
    status.textContent='Restaurant CSV downloaded for '+day+
      '. Verify operator-recorded receipts against actual cash and bank activity separately.';
  }catch(error){
    status.textContent='Restaurant export could not be confirmed: '+error.message;
  }finally{button.disabled=false;}
};
function updateManualRoomFields(){
  $('#manual-room-fields').hidden=$('#restaurant-guest').value!=='manual';
}
async function linkPendingCharge(bill){
  const active=bookings.filter(b=>b.status==='checked_in');
  if(!active.length){alert('No checked-in guest bookings available to link this charge.');return;}
  const candidates=active.map(b=>'#'+b.id+' · '+b.guest_name+' · '+(b.assigned_room||b.category)+' · #'+b.id).join('\\n');
  const entered=prompt('Verify the charge belongs to the correct checked-in booking.\\n'+
    'Original: '+bill.manual_guest+' / '+bill.manual_room+'\\n\\n'+candidates+
    '\\n\\nEnter matching booking ID:');
  if(entered===null)return;
  const booking=active.find(b=>String(b.id)===entered.trim());
  if(!booking){alert('Select a valid checked-in booking ID.');return;}
  const canonical=value=>String(value||'').normalize('NFKC').trim().replace(/\\s+/g,' ').toLowerCase();
  const roomNames=String(booking.assigned_room||'').split(',').map(canonical);
  const mismatch=canonical(bill.manual_guest)!==canonical(booking.guest_name)||
    !roomNames.includes(canonical(bill.manual_room));
  let reason='';
  if(mismatch){
    if(!['owner','manager'].includes(currentUser?.role)){
      alert('The original room or guest differs from this booking. Ask the owner or manager to review and link this charge.');
      return;
    }
    reason=prompt('Room/guest mismatch. Original: '+bill.manual_guest+' / '+bill.manual_room+
      '\\nChosen: '+booking.guest_name+' / '+(booking.assigned_room||'Unassigned')+
      '\\nEnter the reason for the owner/manager override (at least 10 characters):');
    if(reason===null)return;
    if(reason.trim().length<10){alert('Provide a review reason of at least 10 characters.');return;}
  }
  if(!confirm('Link food bill #'+bill.id+' to '+booking.guest_name+
    (mismatch?' with a recorded mismatch override':' after matching guest and room')+
    '? This adds the unpaid charge to their folio.'))return;
  try{
    await api('/api/restaurant/bills/'+bill.id+'/link-booking',{
      method:'POST',body:JSON.stringify({booking_id:booking.id,override:mismatch,reason:reason.trim()})
    });
    await load();
    alert('Restaurant bill linked to the selected guest for settlement.');
  }catch(error){alert(error.message);}
}
$('#menu-search').oninput=renderMenu;
$('#review-restaurant-bill').onclick=()=>{
  if(pendingRestaurantBill){
    $('#restaurant-message').textContent='Previous save not confirmed; retry the unchanged bill instead of reviewing a new one.';
    return;
  }
  try{restaurantBillDraft();}
  catch(error){$('#restaurant-message').textContent=error.message;return;}
  restaurantReviewOpen=true;
  restaurantReviewedRates=new Map(menu.map(item=>[item.id,{
    name:item.name,price_paise:item.price_paise,tax_rate:item.tax_rate}]));
  $('#restaurant-message').textContent='Review and edit the items above. Confirm & save only when the final bill is correct.';
  renderRestaurantReview();
  $('#restaurant-review-heading').focus({preventScroll:true});
  $('#restaurant-review').scrollIntoView({block:'nearest'});
};
$('#edit-restaurant-bill').onclick=()=>{
  if(pendingRestaurantBill)return;
  restaurantReviewOpen=false;restaurantReviewedRates=null;
  renderRestaurantReview();
  $('#restaurant-message').textContent='Draft remains unsaved. Add or remove items, then review it again.';
  $('#menu-search').focus({preventScroll:true});
};
$('#clear-restaurant-cart').onclick=async()=>{
  if(pendingRestaurantBill){
    $('#restaurant-message').textContent='An earlier bill submission is not confirmed. Review saved bills and retry the original request before starting another bill.';
    return;
  }
  if(!cart.length||!await confirmAction({
    title:'Clear this draft bill?',
    detail:'Only unsaved items will be removed. Existing saved bills and payments will not change.',
    confirmLabel:'Clear draft',danger:true
  }))return;
  if(pendingRestaurantBill)return;
  cart=[];restaurantReviewOpen=false;restaurantReviewedRates=null;
  resetBillRecipient();
  $('#restaurant-saved-actions').hidden=true;
  renderCart();$('#restaurant-message').textContent='Unsaved bill cleared.';
};
function resetBillRecipient(){
  for(const id of ['restaurant-table','restaurant-method','restaurant-guest','manual-room-number','manual-room-guest'])
    $('#'+id).value='';
  $('#room-charge-choice').hidden=true;
  $('#manual-room-fields').hidden=true;
  $('#restaurant-payment-hint').textContent='Select the payment method or room for this new bill.';
}
$('#restaurant-method').onchange=()=>{
  $('#restaurant-payment-hint').textContent=$('#restaurant-method').value==='room'?
    'Room charge: unpaid until separately settled or included in the guest folio.':
    'Cash / UPI / card: only select after the payment has actually been received and verified by staff.';
  $('#room-charge-choice').hidden=$('#restaurant-method').value!=='room';
  updateManualRoomFields();
  renderRestaurantReview();
};
$('#restaurant-guest').onchange=()=>{updateManualRoomFields();renderRestaurantReview();};
$('#restaurant-table').onchange=()=>renderRestaurantReview();
$('#manual-room-number').oninput=renderRestaurantReview;
$('#manual-room-guest').oninput=renderRestaurantReview;
// Keep the same immutable intent and UUID after an uncertain response. Never
// create a second financial record while the original attempt is unresolved.
let pendingRestaurantBill=null,restaurantBillSubmitting=false;
function lockPendingRestaurantInputs(locked){
  for(const selector of ['#restaurant-method','#restaurant-table','#restaurant-guest',
    '#manual-room-number','#manual-room-guest']){
    $(selector).disabled=locked;
  }
}
// Persist only the pending request reference. Never cache a cart or a guest's name.
const billIntentKey=()=>opaqueIntentKey('restaurant','restaurant.write');
let checkedMissingBill=null;
function updateBillRecovery(){
  const box=$('#bill-recovery');
  box.hidden=true;
  if(!can('restaurant.write')||!isRestaurantCashier()||pendingRestaurantBill)return;
  try{
    const id=localStorage.getItem(billIntentKey());
    if(!id)return;
    box.hidden=false;
    $('#check-bill-save').hidden=false;
    $('#bill-recovery-note').textContent=id===checkedMissingBill?
      'No receipt found. Verify saved bills, then re-enter the original bill to retry with the same reference.':
      'An earlier save is unconfirmed. Check its receipt before making another bill.';
  }catch{
    box.hidden=false;
    $('#check-bill-save').hidden=false;
    $('#bill-recovery-note').textContent='Enable browser storage before saving bills.';
  }
}
$('#check-bill-save').onclick=async event=>{
  const button=event.currentTarget,note=$('#bill-recovery-note');
  button.disabled=true;
  try{
    const key=billIntentKey();
    await withOpaqueIntent(key,async()=>{
      const id=localStorage.getItem(key);
      if(!id){updateBillRecovery();return;}
      const result=await api('/api/restaurant/bills/request/'+encodeURIComponent(id),{cache:'no-store'});
      if(result.recorded===false){checkedMissingBill=id;updateBillRecovery();return;}
      if(result.recorded!==true||!Number.isSafeInteger(result.id)||result.id<1)
        throw new Error('Receipt unavailable');
      checkedMissingBill=null;
      const link=label('a','Open receipt #'+result.id);
      link.href='/api/restaurant/bills/'+result.id+'/receipt';
      link.target='_blank';link.rel='noopener';
      note.replaceChildren('Bill #'+result.id+' was already saved. Do not enter it again. ',link);
      acknowledgeOpaqueIntent(key,id);
      button.hidden=true;
      try{await load();}catch{ /* The matching receipt is authoritative. */ }
      if(!localStorage.getItem(key))$('#bill-recovery').hidden=false;
    },{readOnly:true});
  }catch{note.textContent='Could not verify the previous bill. Reconnect and check again before saving.';}
  finally{button.disabled=false;}
};
$('#save-restaurant-bill').onclick=async()=>{
  if(restaurantBillSubmitting||!can('restaurant.write'))return;
  const message=$('#restaurant-message');
  try{
    const key=billIntentKey();
    await withOpaqueIntent(key,async()=>{
      const prior=localStorage.getItem(key);
      if(checkedMissingBill&&prior!==checkedMissingBill){
        checkedMissingBill=null;
        updateBillRecovery();
        message.textContent='The earlier bill changed in another tab. Review saved bills before continuing.';
        return;
      }
      if(prior&&prior!==pendingRestaurantBill?.request_id&&prior!==checkedMissingBill){
        updateBillRecovery();
        message.textContent='Check the previous bill before submitting another one.';
        return;
      }
      await submitRestaurantBill(key,prior);
    });
  }catch(error){message.textContent='Check saved bills before retrying. '+error.message;}
};
async function submitRestaurantBill(key,prior){
  const button=$('#save-restaurant-bill'),message=$('#restaurant-message');
  if(restaurantBillSubmitting)return;
  if(!pendingRestaurantBill){
    if(!restaurantReviewOpen){
      message.textContent='Review the draft before committing a financial bill.';
      return;
    }
    if(restaurantPriceDrift()){
      message.textContent='Menu prices or availability changed. Continue editing and review the new bill before saving.';
      renderRestaurantReview();return;
    }
    let body;
    try{body=restaurantBillDraft();}
    catch(error){message.textContent=error.message;return;}
    const total=cart.reduce((sum,x)=>sum+(menu.find(y=>y.id===x.menu_item_id)?.price_paise||0)*x.quantity,0);
    const action=prior?'Retry the previous bill with its original reference':'Save this bill';
    if(!confirm(action+' for '+money(total)+'?\n'+$('#restaurant-review-payment').textContent+
      '\nConfirm the guest or funds received. Saved bills cannot be edited.'))return;
    body.request_id=prior||retainOpaqueIntent(key);
    checkedMissingBill=null;
    $('#bill-recovery').hidden=true;
    $('#check-bill-save').hidden=false;
    pendingRestaurantBill=body;
    lockPendingRestaurantInputs(true);
    renderCart();
  }else if(!confirm('A previous bill submission was not confirmed. Check the saved bills first. Retry the EXACT original bill with the same request ID? Changes to the current cart will not be submitted.')){
    return;
  }
  restaurantBillSubmitting=true;button.disabled=true;
  let confirmedBillId=null;
  try{
    let saved;
    try{
      saved=await api('/api/restaurant/bills',{
        method:'POST',body:JSON.stringify(pendingRestaurantBill)
      });
      if(!Number.isSafeInteger(saved?.id)||saved.id<1)throw new Error('Bill save response did not contain a valid receipt ID');
    }catch(error){
      const recovery=await reconcileRestaurantSaveFailure(error,()=>api(
        '/api/restaurant/bills/request/'+encodeURIComponent(pendingRestaurantBill.request_id)));
      if(recovery.state==='recorded'){
        saved={id:recovery.id};
      }else if(recovery.state==='rejected'){
        acknowledgeOpaqueIntent(key,pendingRestaurantBill.request_id);
        pendingRestaurantBill=null;
        lockPendingRestaurantInputs(false);
        restaurantReviewOpen=false;restaurantReviewedRates=null;
        renderCart();
        throw error;
      }else{
        message.textContent=recovery.detail;
        message.focus({preventScroll:true});
        return;
      }
    }
    confirmedBillId=saved.id;
    acknowledgeOpaqueIntent(key,pendingRestaurantBill.request_id);
    // A lost POST response may be reconciled with an ID-only lookup. The
    // original reviewed item snapshots, not possibly newer menu prices,
    // remain authoritative for the saved-state confirmation amount.
    const savedTotal=saved.total_paise??pendingRestaurantBill.items.reduce((n,item)=>
      n+item.unit_price_paise*item.quantity,0);
    lastSavedRestaurantBill={id:saved.id,total_paise:savedTotal,method:pendingRestaurantBill.payment_method};
    pendingRestaurantBill=null;
    lockPendingRestaurantInputs(false);
    restaurantReviewOpen=false;restaurantReviewedRates=null;
    cart=[];
    resetBillRecipient();
    renderCart();
    $('#restaurant-saved-summary').textContent='Saved bill #'+saved.id+' · '+money(savedTotal)+
      ' · '+(lastSavedRestaurantBill.method==='room'?'Unpaid room charge':'Payment recorded by staff');
    $('#restaurant-saved-actions').hidden=false;
    $('#restaurant-saved-print-status').textContent=
      'Printing not checked here. Confirm the Ethernet paper before retrying any previous attempt.';
    message.replaceChildren();
    const savedMessage=lastSavedRestaurantBill.method==='room'?'Unpaid room charge recorded. ':
      'Payment was recorded manually; FortLedger did not verify a bank transfer. ';
    message.append(document.createTextNode('Bill #'+saved.id+' saved once. '+savedMessage));
    const link=label('a','Open saved receipt #'+saved.id);
    link.href='/api/restaurant/bills/'+encodeURIComponent(saved.id)+'/receipt';
    link.target='_blank';link.rel='noopener';
    message.append(link);
    message.focus({preventScroll:true});
    try{
      const updated=await load();
      if(updated===false)message.append(document.createTextNode(' A newer workspace refresh is in progress.'));
    }catch(error){
      message.append(document.createTextNode(' Refresh failed: '+error.message+'. The bill is already saved; use Refresh to reload, not Save again.'));
    }
  }catch(error){
    message.textContent=confirmedBillId?'Bill #'+confirmedBillId+' was saved. Refresh the workspace or open saved bills.':
      pendingRestaurantBill?'Bill outcome unconfirmed. Check saved bills before retrying.':'Bill was not saved: '+error.message;
    message.focus({preventScroll:true});}
  finally{restaurantBillSubmitting=false;renderRestaurantReview();}
}
async function refreshLastSavedPrintState(){
  if(!lastSavedRestaurantBill)return;
  const status=$('#restaurant-saved-print-status');
  try{
    const result=await api('/api/restaurant/bills/'+lastSavedRestaurantBill.id+'/print-status');
    const job=result.status;
    status.textContent=!job?'No recorded Ethernet print attempt.':
      job.state==='sent_unverified'?'Sent to LAN printer; physical paper NOT verified. Inspect before reprint.':
      job.state==='sending'?'Printer request in progress or interrupted. Check paper before retry.':
      job.state==='uncertain'?'Print delivery uncertain. Check physical paper before retry.':
      'Printer status unknown; inspect paper.';
  }catch(error){status.textContent='Cannot check printer status: '+error.message;}
}
$('#restaurant-lan-print-last').onclick=async()=>{
  if(!lastSavedRestaurantBill||!isRestaurantCashier())return;
  const button=$('#restaurant-lan-print-last');
  button.disabled=true;
  try{await sendSavedReceiptToLan(lastSavedRestaurantBill.id,refreshLastSavedPrintState);}
  finally{button.disabled=false;}
};
$('#restaurant-print-last').onclick=()=>{
  if(lastSavedRestaurantBill)showRestaurantReceipt(lastSavedRestaurantBill.id);
};
$('#restaurant-new-after-save').onclick=()=>{
  $('#restaurant-saved-actions').hidden=true;
  restaurantWorkspaceTab='new';renderRestaurantWorkspaceTab();
  if(restaurantCartOpen)closeRestaurantMobileCart();
  $('#menu-search').focus({preventScroll:true});
};

let restaurantCorrectionInboxOffset=0,restaurantCorrectionInboxFilter='open',restaurantCorrectionInboxRevision=0;
async function refreshRestaurantCorrectionInbox(reset=true){
  if(!can('restaurant.correction.preview')||!['owner','manager'].includes(currentUser?.role))return;
  const filter=$('#restaurant-correction-inbox-state').value;
  if(reset||restaurantCorrectionInboxFilter!==filter){
    restaurantCorrectionInboxOffset=0;
    restaurantCorrectionInboxFilter=filter;
    $('#restaurant-correction-inbox-results').replaceChildren();
  }
  const version=++restaurantCorrectionInboxRevision;
  const more=$('#restaurant-correction-inbox-more'),refresh=$('#restaurant-correction-inbox-refresh');
  more.disabled=true;refresh.disabled=true;
  try{
    const params=new URLSearchParams({status:filter,offset:String(restaurantCorrectionInboxOffset)});
    const data=await api('/api/restaurant/correction-cases/inbox?'+params);
    if(version!==restaurantCorrectionInboxRevision)return;
    $('#restaurant-correction-inbox-count').textContent=data.counts.awaiting_owner+
      ' awaiting owner · '+data.counts.needs_accountant+
      ' needing accountant · '+data.total+' matching '+filter.replaceAll('_',' ');
    const list=$('#restaurant-correction-inbox-results');
    if(!data.items.length&&!restaurantCorrectionInboxOffset)
      list.append(label('p','No correction cases match this filter.','muted'));
    for(const entry of data.items){
      const card=label('article',undefined,'restaurant-history-card');
      const title=label('strong','Case #'+entry.id+' · Bill #'+entry.bill_id);
      const amount=label('p','Proposed correction '+money(entry.proposal.proposed_gross_paise)+
        ' · '+entry.status.replaceAll('_',' ')+' · no financial adjustment');
      const reason=label('p',entry.proposal.reason,'muted');
      const source=label('button','Inspect original bill #'+entry.bill_id,'secondary');
      source.type='button';
      source.onclick=()=>{
        const search=$('#restaurant-history-search');
        search.value='#'+entry.bill_id;
        restaurantBillFilter='all';
        restaurantHistoryLimit=Math.max(restaurantHistoryLimit,30);
        renderRestaurantHistory();
        $('#restaurant-admin-history-slot').scrollIntoView({block:'start',behavior:'smooth'});
        const match=$('#restaurant-bill-'+entry.bill_id);
        if(match)match.scrollIntoView({block:'center',behavior:'smooth'});
      };
      card.append(title,amount,reason,
        label('small','Requested by '+entry.actor_username+' · '+entry.created_at+' UTC'),source);
      for(const risk of entry.review_alerts||[]){
        const related=risk.related_case_ids.map(id=>'#'+id).join(', ');
        const quantityWarning=risk.code==='proposed_quantities_exceed_saved_line'?
          ' Total proposed quantity '+risk.active_proposed_quantity+
          ' exceeds original '+risk.original_quantity+'.':'';
        card.append(label('p','Review caution: original line '+(risk.line_index+1)+
          ' also appears in active case(s) '+related+'.'+quantityWarning+
          ' These are unapproved proposals, not credits or refunds.','error'));
      }
      list.append(card);
    }
    restaurantCorrectionInboxOffset+=data.items.length;
    more.hidden=restaurantCorrectionInboxOffset>=data.total;
    more.textContent='Show more cases ('+(data.total-restaurantCorrectionInboxOffset)+' left)';
  }catch(error){
    $('#restaurant-correction-inbox-count').textContent='Correction inbox unavailable: '+error.message;
    more.hidden=true;
  }finally{if(version===restaurantCorrectionInboxRevision){more.disabled=false;refresh.disabled=false;}}
}
$('#restaurant-correction-inbox').addEventListener('toggle',event=>{
  if(event.currentTarget.open)void refreshRestaurantCorrectionInbox();
});
$('#restaurant-correction-inbox-refresh').onclick=()=>refreshRestaurantCorrectionInbox();
$('#restaurant-correction-inbox-state').onchange=()=>refreshRestaurantCorrectionInbox();
$('#restaurant-correction-inbox-more').onclick=()=>refreshRestaurantCorrectionInbox(false);

let tablesAdmin=[],tablesAdminBusy=false;
function renderRestaurantTableManagement(){
  const list=$('#restaurant-table-admin-list');list.replaceChildren();
  for(const item of tablesAdmin){
    const row=label('div',undefined,'restaurant-table-admin-row');
    const name=label('span',item.label+' · '+(item.active?'Available':'Hidden'));
    const toggle=label('button',item.active?'Hide':'Make available','secondary');
    toggle.type='button';toggle.disabled=tablesAdminBusy;
    toggle.onclick=async()=>{
      if(tablesAdminBusy||!can('menu.manage'))return;
      if(!await confirmAction({title:(item.active?'Hide ':'Show ')+item.label+'?',
        detail:'Existing food receipts retain the original table name. Current unsaved bills must be re-reviewed if a table is hidden.',
        confirmLabel:item.active?'Hide table':'Show table'}))return;
      tablesAdminBusy=true;toggle.disabled=true;
      try{
        await api('/api/restaurant/tables/'+item.id+'/visibility',{
          method:'PATCH',body:JSON.stringify({active:!Boolean(item.active),expected_active:Boolean(item.active)})
        });
        await load();await refreshRestaurantTablesManagement();
        $('#restaurant-table-admin-message').textContent='Table visibility updated; saved receipts unchanged.';
      }catch(error){
        $('#restaurant-table-admin-message').textContent='Change not confirmed: '+error.message;
        try{await refreshRestaurantTablesManagement();}catch{}
      }finally{tablesAdminBusy=false;}
    };
    row.append(name,toggle);list.append(row);
  }
  if(!tablesAdmin.length)list.append(label('p','No dining tables yet. Add only the physical table names you actually use.','muted'));
}
async function refreshRestaurantTablesManagement(){
  if(!can('menu.manage'))return;
  tablesAdmin=await api('/api/restaurant/tables/all');
  renderRestaurantTableManagement();
}
$('#restaurant-table-management').addEventListener('toggle',()=>{
  if($('#restaurant-table-management').open)void refreshRestaurantTablesManagement().catch(error=>{
    $('#restaurant-table-admin-message').textContent='Could not read table names: '+error.message;
  });
});
$('#restaurant-table-create').onsubmit=async event=>{
  event.preventDefault();
  if(tablesAdminBusy||!can('menu.manage'))return;
  const form=event.currentTarget,message=$('#restaurant-table-admin-message');
  const name=form.elements.namedItem('label').value.trim();
  if(!name)return;
  tablesAdminBusy=true;form.querySelector('button').disabled=true;
  try{
    await api('/api/restaurant/tables',{method:'POST',body:JSON.stringify({label:name})});
    form.reset();
    await load();await refreshRestaurantTablesManagement();
    message.textContent='Dining table '+name+' added. Staff may now select it on a new bill.';
  }catch(error){message.textContent='Table not created: '+error.message;}
  finally{tablesAdminBusy=false;form.querySelector('button').disabled=false;}
};

// Batch table setup is opt-in. Never infer physical tables from the seven hotel rooms.
let tableSetupReview=null;
const tableSetupMessage=$('#restaurant-table-bulk-message');
const tableSetupApply=$('#restaurant-table-bulk-apply');
function invalidateTableSetup(){
  tableSetupReview=null;tableSetupApply.hidden=true;
  tableSetupMessage.textContent='';
}
const tableSetupNames=()=>$('#restaurant-table-bulk-names').value.split(/\r?\n/)
  .map(name=>name.trim()).filter(Boolean);
$('#restaurant-table-bulk-names').addEventListener('input',invalidateTableSetup);
$('#restaurant-table-bulk-generate').onclick=()=>{
  const prefix=$('#restaurant-table-bulk-prefix').value.trim();
  const count=Number($('#restaurant-table-bulk-count').value);
  if(!prefix||!Number.isSafeInteger(count)||count<1||count>30){
    tableSetupMessage.textContent='Enter a prefix and 1–30 actual physical tables.';return;
  }
  const names=Array.from({length:count},(_,i)=>prefix+' '+(i+1));
  if(names.some(name=>name.length>30)){
    tableSetupMessage.textContent='Generated table names must be at most 30 characters.';return;
  }
  $('#restaurant-table-bulk-names').value=names.join('\n');
  invalidateTableSetup();
  tableSetupMessage.textContent='Review the generated names before previewing; nothing has been created.';
};
$('#restaurant-table-bulk-preview').onclick=async()=>{
  if(tablesAdminBusy||!can('menu.manage'))return;
  const labels=tableSetupNames();
  tableSetupApply.hidden=true;tableSetupReview=null;
  if(labels.length<1||labels.length>30){
    tableSetupMessage.textContent='Enter 1–30 actual physical table names.';return;
  }
  tablesAdminBusy=true;
  const button=$('#restaurant-table-bulk-preview');button.disabled=true;
  try{
    const plan=await api('/api/restaurant/tables/setup/preview',{
      method:'POST',body:JSON.stringify({labels})
    });
    tableSetupReview={labels,review_token:plan.review_token};
    tableSetupMessage.textContent=plan.to_create.length+' new table(s): '+
      (plan.to_create.join(', ')||'none')+' · '+plan.already_active.length+
      ' already active · '+plan.already_hidden.length+
      ' already hidden (will stay hidden). No saved bills change.';
    tableSetupApply.hidden=plan.to_create.length===0;
  }catch(error){tableSetupMessage.textContent='Cannot preview table setup: '+error.message;}
  finally{tablesAdminBusy=false;button.disabled=false;}
};
tableSetupApply.onclick=async()=>{
  if(tablesAdminBusy||!tableSetupReview||!can('menu.manage'))return;
  const intent=tableSetupReview;
  if(!await confirmAction({title:'Create reviewed dining table names?',
    detail:'Only missing names will be added. Existing hidden tables and all saved receipts stay untouched.',
    confirmLabel:'Create missing tables'}))return;
  tablesAdminBusy=true;tableSetupApply.disabled=true;
  try{
    const result=await api('/api/restaurant/tables/setup/apply',{
      method:'POST',body:JSON.stringify(intent)
    });
    invalidateTableSetup();
    await load();await refreshRestaurantTablesManagement();
    tableSetupMessage.textContent=result.created.length+
      ' physical table label(s) created. Existing/hidden table labels preserved.';
  }catch(error){
    invalidateTableSetup();
    tableSetupMessage.textContent='Table setup not confirmed: '+error.message+
      '. Refresh and preview again before trying; no automatic retry.';
    try{await refreshRestaurantTablesManagement();}catch{}
  }finally{tablesAdminBusy=false;tableSetupApply.disabled=false;}
};

let bundledMenuPreview=null,bundledMenuBusy=false,bundledMenuRevision=0;
function renderBundledMenuPreview(){
  const box=$('#bundled-menu-review');box.replaceChildren();
  const action=$('#bundled-menu-sync');
  action.disabled=bundledMenuBusy||!bundledMenuPreview||!$('#bundled-menu-gst-ack').checked||
    bundledMenuPreview.missing===0;
  if(!bundledMenuPreview)return;
  const plan=bundledMenuPreview;
  const totals=label('p',plan.count+' dishes · '+plan.missing+
    ' missing to add · '+plan.preserved+' existing dishes will be preserved','muted');
  box.append(totals);
  const scroll=label('div',undefined,'import-preview-scroll');
  scroll.setAttribute('role','region');
  scroll.setAttribute('aria-label','Complete prebuilt Garh Jaisal dish review');
  scroll.tabIndex=0;
  const table=label('table',undefined,'import-preview-table');
  const thead=label('thead'),heading=label('tr');
  for(const name of ['Dish','Category','Printed price','Provisional GST','Change']){
    const th=label('th',name);th.scope='col';heading.append(th);
  }
  thead.append(heading);table.append(thead);
  const tbody=label('tbody');
  for(const item of plan.preview){
    const tr=label('tr');
    tr.append(label('td',item.name),label('td',item.category),
      label('td',money(item.price_paise)),label('td',item.tax_rate+'%'),
      label('td',item.change==='missing'?'Will add':'Keep current item unchanged'));
    if(item.change==='preserved')tr.title='Existing price, GST and availability remain unchanged';
    tbody.append(tr);
  }
  table.append(tbody);scroll.append(table);box.append(scroll);
}
async function refreshBundledMenuPreview(){
  if(!can('menu.manage'))return;
  const revision=++bundledMenuRevision;
  bundledMenuPreview=null;
  $('#bundled-menu-gst-ack').checked=false;
  renderBundledMenuPreview();
  const message=$('#bundled-menu-message');
  message.textContent='Comparing the prebuilt dishes to your saved menu…';
  const result=await api('/api/restaurant/menu/bundled/preview');
  if(revision!==bundledMenuRevision)return;
  bundledMenuPreview=result;
  renderBundledMenuPreview();
  message.textContent=result.missing===0?
    'All '+result.count+' prebuilt dishes are already represented. No menu changes required.':
    result.missing+' new dishes can be added. '+result.preserved+
      ' existing dishes will not be changed. Verify GST before syncing.';
}
$('#bundled-menu-preview').onclick=()=>refreshBundledMenuPreview().catch(error=>{
  $('#bundled-menu-message').textContent='Cannot review prebuilt menu: '+error.message;
});
$('#bundled-menu-gst-ack').onchange=renderBundledMenuPreview;
$('#bundled-menu-sync').onclick=async()=>{
  if(!can('menu.manage')||bundledMenuBusy||!bundledMenuPreview||
    !$('#bundled-menu-gst-ack').checked||bundledMenuPreview.missing===0)return;
  const preview=bundledMenuPreview,confirm=await confirmAction({
    title:'Add '+preview.missing+' missing menu dishes?',
    detail:'The printed prices are from Garh Jaisal Kitchen. The CSV GST rate is provisional 5%, not independently verified. You must verify the GST treatment before billing. Existing prices, GST, hidden items and saved receipts remain unchanged.',
    confirmLabel:'Add missing dishes'
  });
  if(!confirm)return;
  bundledMenuBusy=true;renderBundledMenuPreview();
  const status=$('#bundled-menu-message');
  try{
    const result=await api('/api/restaurant/menu/bundled/sync',{method:'POST',
      body:JSON.stringify({preview_token:preview.preview_token,
        confirm_sync:true,confirm_provisional_gst:true})});
    bundledMenuPreview=null;bundledMenuRevision++;renderBundledMenuPreview();
    try{
      await load();
      if($('#menu-availability-section').open)await refreshMenuAvailability();
      await refreshBundledMenuPreview();
      status.textContent=result.added+' dishes added from the built-in menu. '+
        result.preserved+' existing dishes kept unchanged. Check GST before issuing bills.';
    }catch(error){
      status.textContent=result.added+' dishes were saved; refresh the screen to see them. '+
        'Do not sync again until you review the current menu: '+error.message;
    }
  }catch(error){
    status.textContent='Sync not confirmed: '+error.message+
      '. Review the menu again before retrying; no existing prices are overwritten.';
    bundledMenuPreview=null;
    renderBundledMenuPreview();
  }finally{bundledMenuBusy=false;renderBundledMenuPreview();}
};

let validatedMenuCsv=null,menuImportGeneration=0,menuImportRows=[],menuImportInFlight=false;
// Menu availability is separate from CSV price changes. It never edits a bill
// or menu identity; the server checks the expected state and audits the actor.
let menuAvailabilityItems=[],menuAvailabilityBusy=false,menuAvailabilityRevision=0,menuAvailabilityVerified=false;
function renderMenuAvailability(focusId=null){
  const container=$('#menu-availability-items');container.replaceChildren();
  const query=$('#menu-availability-search').value.trim().toLocaleLowerCase();
  const visible=menuAvailabilityItems.filter(item=>
    (item.name+' '+item.category).toLocaleLowerCase().includes(query));
  $('#menu-availability-count').textContent=visible.length+' of '+menuAvailabilityItems.length+' dishes';
  for(const item of visible){
    const row=label('div',undefined,'menu-availability-row');
    row.dataset.menuId=String(item.id);
    const details=label('div',undefined,'menu-availability-detail');
    details.append(label('strong',item.name));
    details.append(label('small',item.category+' · '+money(item.price_paise)+
      ' · GST '+item.tax_rate+'% · '+(item.active?'Available':'Unavailable')));
    const button=label('button',item.active?'Mark unavailable':'Make available','secondary');
    button.type='button';button.disabled=menuAvailabilityBusy||!menuAvailabilityVerified;
    button.setAttribute('aria-label',(item.active?'Mark unavailable: ':'Make available: ')+item.name);
    button.onclick=()=>changeMenuAvailability(item);
    const edit=label('button','Edit price','secondary');edit.type='button';
    edit.disabled=menuAvailabilityBusy||!menuAvailabilityVerified;
    edit.setAttribute('aria-label','Edit current price and GST for '+item.name);
    edit.onclick=()=>openMenuPriceEditor(item);
    row.append(details,edit,button);container.append(row);
  }
  if(!visible.length)container.append(label('p',menuAvailabilityItems.length?
    'No dishes match the search.':'No menu items configured. Import a CSV first.','muted'));
  if(focusId!==null)container.querySelector('[data-menu-id="'+focusId+'"] button')?.focus({preventScroll:true});
}

let priceEditorItem=null,priceEditorBusy=false;
function priceToPaise(value){
  const input=String(value).trim();
  if(!/^[0-9]{1,9}(?:\.[0-9]{1,2})?$/.test(input))
    throw new Error('Enter a non-negative rupee amount with at most two decimal places');
  const [whole,cents='']=input.split('.');
  const paise=Number(whole)*100+Number(cents.padEnd(2,'0'));
  if(!Number.isSafeInteger(paise)||paise>10000000000)
    throw new Error('Price exceeds allowed amount');
  return paise;
}
function openMenuPriceEditor(item){
  if(!can('menu.manage')||menuAvailabilityBusy||!menuAvailabilityVerified)return;
  priceEditorItem={...item};
  const form=$('#menu-price-form');
  form.reset();
  form.elements.namedItem('price').value=(item.price_paise/100).toFixed(2);
  form.elements.namedItem('tax_rate').value=String(item.tax_rate);
  $('#menu-price-item').textContent=item.name+' · '+item.category;
  $('#menu-price-previous').textContent='Current '+money(item.price_paise)+
    ' (GST-inclusive), GST '+item.tax_rate+'%. This changes future bills only.';
  $('#menu-price-message').textContent='';
  $('#menu-price-dialog').showModal();
}
$('#menu-price-cancel').onclick=()=>$('#menu-price-dialog').close();
$('#menu-price-form').onsubmit=async event=>{
  event.preventDefault();
  if(priceEditorBusy||!can('menu.manage')||!priceEditorItem)return;
  const form=event.currentTarget,message=$('#menu-price-message'),item=priceEditorItem;
  let price,tax;
  try{
    price=priceToPaise(form.elements.namedItem('price').value);
    tax=Number(form.elements.namedItem('tax_rate').value);
    if(!Number.isInteger(tax)||tax<0||tax>28)throw new Error('GST must be a whole percentage from 0 to 28');
    if(price===item.price_paise&&tax===item.tax_rate)throw new Error('Change price or GST before saving');
  }catch(error){message.textContent=error.message;return;}
  const reason=form.elements.namedItem('reason').value.trim();
  if(reason.length<10||reason.length>300){message.textContent='Provide a reason of 10–300 characters';return;}
  if(!confirm('Change '+item.name+' from '+money(item.price_paise)+' at '+item.tax_rate+
    '% GST to '+money(price)+' at '+tax+'% GST? Only future bills change; verify the applicable GST before proceeding.'))return;
  const button=form.querySelector('[type=submit]');button.disabled=true;priceEditorBusy=true;
  try{
    await api('/api/restaurant/menu/'+item.id+'/price',{method:'PATCH',body:JSON.stringify({
      price_paise:price,tax_rate:tax,expected_price_paise:item.price_paise,
      expected_tax_rate:item.tax_rate,reason
    })});
    $('#menu-price-dialog').close();priceEditorItem=null;
    restaurantReviewOpen=false; // force a fresh review if this manager also has an unsaved draft
    await load();await refreshMenuAvailability();
    $('#menu-availability-message').textContent=item.name+' updated for new bills. Original receipts remain unchanged.';
  }catch(error){
    message.textContent='Price change not confirmed: '+error.message+'. Refresh the dish before retrying.';
    if(/changed since review/.test(error.message)){
      try{await refreshMenuAvailability();}catch{}
    }
  }finally{priceEditorBusy=false;button.disabled=false;}
};

async function refreshMenuAvailability(){
  if(!can('menu.manage'))return;
  const revision=++menuAvailabilityRevision;
  menuAvailabilityVerified=false;
  renderMenuAvailability();
  $('#menu-availability-message').textContent='Reading current menu availability…';
  const latest=await api('/api/restaurant/menu/all');
  if(revision!==menuAvailabilityRevision)return;
  menuAvailabilityItems=latest;
  menuAvailabilityVerified=true;
  renderMenuAvailability();
  $('#menu-availability-message').textContent='Current menu availability loaded. Review each dish before changing it.';
}
async function changeMenuAvailability(item){
  if(!can('menu.manage')||menuAvailabilityBusy||!menuAvailabilityVerified)return;
  const wasActive=Boolean(item.active),makeActive=!wasActive;
  const verb=makeActive?'Make available':'Mark unavailable';
  if(!await confirmAction({
    title:verb+' '+item.name+'?',
    detail:makeActive?
      'It will become selectable for new bills. Saved receipts remain unchanged.':
      'It will disappear from new bills. Saved receipts and original prices remain unchanged.',
    confirmLabel:verb
  }))return;
  menuAvailabilityBusy=true;
  menuAvailabilityVerified=false;
  menuAvailabilityRevision++; // invalidate a read already in flight
  renderMenuAvailability();
  const message=$('#menu-availability-message');
  try{
    await api('/api/restaurant/menu/'+item.id+'/availability',{
      method:'PATCH',body:JSON.stringify({active:makeActive,expected_active:wasActive})
    });
    message.textContent=item.name+(makeActive?' is now available.':' is now unavailable.')+
      ' Existing saved receipts are unchanged.';
    try{
      await load();
      await refreshMenuAvailability();
      message.textContent=item.name+(makeActive?' is now available.':' is now unavailable.')+
        ' Both the menu and staff bill view were refreshed.';
    }catch(error){
      message.textContent='Availability was saved, but the screen could not refresh: '+
        error.message+'. Refresh to verify the current menu.';
    }
  }catch(error){
    message.textContent='Change not confirmed: '+error.message+
      '. Refresh current availability before trying another change.';
    try{await refreshMenuAvailability();}
    catch(refreshError){message.textContent+=' Refresh failed: '+refreshError.message;}
  }finally{
    menuAvailabilityBusy=false;
    renderMenuAvailability(item.id);
  }
}
$('#menu-availability-search').oninput=()=>renderMenuAvailability();
$('#menu-availability-refresh').onclick=()=>refreshMenuAvailability().catch(error=>{
  $('#menu-availability-message').textContent='Could not load current menu: '+error.message;
});
$('#menu-availability-section').addEventListener('toggle',()=>{
  if($('#menu-availability-section').open&&can('menu.manage'))
    refreshMenuAvailability().catch(error=>{
      $('#menu-availability-message').textContent='Could not load current menu: '+error.message;
    });
});

function clearMenuImportReview(){
  validatedMenuCsv=null;menuImportRows=[];
  $('#import-menu').disabled=true;
  $('#menu-import-review-controls').hidden=true;
  $('#menu-import-preview').replaceChildren();
}
function renderMenuImportReview(){
  const list=$('#menu-import-preview');list.replaceChildren();
  if(!validatedMenuCsv)return;
  const query=$('#menu-import-search').value.trim().toLocaleLowerCase();
  const category=$('#menu-import-category').value;
  const change=$('#menu-import-change').value;
  const selected=menuImportRows.filter(item=>
    (category==='all'||item.category===category)&&
    (change==='all'||(change==='changes'?item.change!=='unchanged':item.change===change))&&
    (item.name+' '+item.category+' '+item.row_number).toLocaleLowerCase().includes(query));
  $('#menu-import-row-count').textContent=selected.length+' of '+menuImportRows.length+' preview rows';
  const container=label('div',undefined,'import-preview-scroll');
  container.setAttribute('role','region');
  container.setAttribute('aria-label','Complete reviewed menu changes');
  container.tabIndex=0;
  const table=label('table',undefined,'import-preview-table');
  const head=label('thead'),headerRow=label('tr');
  for(const title of ['CSV row','Menu item','Category','Change','Current price','Imported price','GST rate','Review notes']){
    const th=label('th',title);th.scope='col';headerRow.append(th);
  }
  head.append(headerRow);table.append(head);
  const body=label('tbody');
  for(const item of selected){
    const row=label('tr');row.dataset.change=item.change;
    const status=label('strong',item.change==='suspicious'?'Needs review':item.change);
    status.className='menu-import-status';status.dataset.change=item.change;
    const col=label('td');col.append(status);
    const old=item.old_price_paise===null?'New item':money(item.old_price_paise);
    const tax=item.old_tax_rate===null?item.tax_rate+'%':
      item.old_tax_rate===item.tax_rate?item.tax_rate+'%':
      item.old_tax_rate+'% → '+item.tax_rate+'%';
    const priceChange=item.old_price_paise!==null&&item.price_delta_paise!==0?
      ' ('+(item.price_delta_paise>0?'+':'')+money(item.price_delta_paise)+')':'';
    row.append(label('td',String(item.row_number)),label('td',item.name),
      label('td',item.category),col,label('td',old),
      label('td',money(item.price_paise)+priceChange),label('td',tax),
      label('td',item.concern||(item.reactivates?'Reactivates previously inactive item':'—')));
    body.append(row);
  }
  table.append(body);container.append(table);list.append(container);
  if(!selected.length)list.append(label('p','No preview rows match these filters.','muted'));
}
$('#menu-import-search').oninput=renderMenuImportReview;
$('#menu-import-category').onchange=renderMenuImportReview;
$('#menu-import-change').onchange=renderMenuImportReview;
$('#menu-csv').onchange=()=>{
  menuImportGeneration++;
  clearMenuImportReview();
  $('#menu-import-message').textContent='New file selected. Check this file before importing.';
};
$('#preview-menu').onclick=async()=>{
  const message=$('#menu-import-message'),file=$('#menu-csv').files[0];
  const generation=++menuImportGeneration;
  clearMenuImportReview();
  if(!file){message.textContent='Choose a CSV file first.';return;}
  if(file.size>65000){message.textContent='CSV must be smaller than 65 KB.';return;}
  message.textContent='Checking the selected menu file and comparing existing prices…';
  $('#preview-menu').disabled=true;
  try{
    const csv=await file.text();
    if(generation!==menuImportGeneration||$('#menu-csv').files[0]!==file)return;
    const result=await api('/api/restaurant/menu/preview',{
      method:'POST',body:JSON.stringify({csv})
    });
    // A stale response must NEVER reenable Import for a newly selected file.
    if(generation!==menuImportGeneration||$('#menu-csv').files[0]!==file)return;
    if(!result.preview_token||!Array.isArray(result.preview))
      throw new Error('Server did not verify the menu preview; update FortLedger');
    validatedMenuCsv={csv,file,preview_token:result.preview_token,summary:result.summary};
    menuImportRows=result.preview;
    const categories=$('#menu-import-category');categories.replaceChildren();
    const all=label('option','All categories');all.value='all';categories.append(all);
    for(const category of Object.keys(result.category_counts||{})){
      const option=label('option',category);option.value=category;categories.append(option);
    }
    $('#menu-import-search').value='';
    $('#menu-import-change').value='all';
    $('#menu-import-review-controls').hidden=false;
    renderMenuImportReview();
    const count=result.summary;
    message.textContent=result.count+' rows inspected: '+count.new+' new, '+
      count.updated+' updated, '+count.unchanged+' unchanged, '+
      count.suspicious+' require special review. '+
      (count.suspicious?'Review flagged prices or GST rates before confirming. ':
      'No unusual price or GST changes found. ')+
      'Older menu items not in this file will not be deleted.';
    $('#import-menu').disabled=false;
  }catch(error){
    if(generation===menuImportGeneration){
      clearMenuImportReview();message.textContent='Menu review failed: '+error.message;
    }
  }finally{$('#preview-menu').disabled=false;}
};
$('#import-menu').onclick=async()=>{
  const message=$('#menu-import-message'),approved=validatedMenuCsv;
  if(!approved||$('#menu-csv').files[0]!==approved.file){
    message.textContent='Check the exact currently selected CSV before importing.';return;
  }
  if(menuImportInFlight)return;
  const {new:added,updated,unchanged,suspicious}=approved.summary;
  if(!confirm('Apply this EXACT menu preview? '+added+' new, '+updated+
    ' standard updates, '+suspicious+' flagged changes, '+unchanged+
    ' unchanged. Historical restaurant receipts will not change.'))return;
  let approve_suspicious=false;
  if(suspicious){
    approve_suspicious=confirm(suspicious+' rows have unusually large price or GST changes. '+
      'Inspect those rows carefully and confirm with the person responsible for pricing. Approve these changes?');
    if(!approve_suspicious)return;
  }
  menuImportInFlight=true;
  const button=$('#import-menu');button.disabled=true;
  $('#preview-menu').disabled=true;$('#menu-csv').disabled=true;
  message.textContent='Applying the reviewed menu changes…';
  try{
    const result=await api('/api/restaurant/menu/import',{
      method:'POST',body:JSON.stringify({
        csv:approved.csv,preview_token:approved.preview_token,
        confirm_import:true,approve_suspicious
      })
    });
    menuImportGeneration++;
    clearMenuImportReview();
    $('#menu-csv').value='';
    message.textContent='Menu import recorded: '+result.imported+' rows processed. '+
      'New prices apply to future bills only; existing receipts are unchanged.';
    try{await load();}catch(error){
      message.textContent+=' Workspace refresh failed: '+error.message+'. Use Refresh to view the current menu.';
    }
  }catch(error){
    menuImportGeneration++;
    clearMenuImportReview();
    message.textContent=(error instanceof TypeError?
      'Menu import outcome not confirmed. Reconnect and review the current menu; do not assume changes failed. ':
      'Menu import stopped without confirmation. Review the latest menu and preview again. ')+error.message;
  }finally{
    menuImportInFlight=false;$('#preview-menu').disabled=false;$('#menu-csv').disabled=false;
  }
};

let activeFolioBooking=null,reviewedFolio=null,folioRefreshRevision=0;
async function showFolio(booking){
  activeFolioBooking=booking.id;reviewedFolio=null;
  $('#folio-combined').disabled=true;
  $('#folio-summary').textContent='Loading current folio…';
  $('#folio-message').textContent='';
  $('#folio-dialog').showModal();
  await refreshFolio();
  // A read-only invoice readiness preview; never starts a financial write.
  void refreshCheckoutInvoicePreflight();
}
async function refreshCheckoutInvoicePreflight(){
  const id=activeFolioBooking;
  const node=$('#folio-invoice-preflight-results'),button=$('#folio-invoice-preflight-refresh');
  button.disabled=true;
  node.replaceChildren(label('p','Checking the saved source ledger…','muted'));
  try{
    const result=await api('/api/bookings/'+id+'/checkout-invoice-preflight');
    if(activeFolioBooking!==id)return;
    node.replaceChildren(label('strong','Tax invoice: held for accountant review'),
      label('p','Accommodation '+money(result.accommodation.current_charge_paise)+
        ' · linked food room charges '+money(result.totals.restaurant_room_charges_paise)+
        ' · total recorded charges '+money(result.totals.charges_paise)),
      label('p','Operator-recorded receipts '+money(result.totals.operator_recorded_paise)+
        ' · balance requiring follow-up '+money(result.totals.due_paise)),
      label('p','Proforma '+(result.original_proforma?.number||'not yet saved')+
        ' · billing recipient '+result.billing_recipient.name+' (unconfirmed)','muted'));
    for(const bill of result.restaurant_room_charges)
      node.append(label('p','Linked food bill #'+bill.bill_id+' · '+money(bill.total_paise)+
        ' · '+bill.payment_state.replaceAll('_',' '),'muted'));
    const unresolved=label('div');
    unresolved.append(label('strong',result.blockers.length+' issuance blockers · '+result.warnings.length+' review notices'));
    for(const issue of [...result.blockers,...result.warnings]){
      const item=label('p',issue.message,'muted');
      item.prepend(document.createTextNode(result.blockers.includes(issue)?'Blocked: ':'Review: '));
      unresolved.append(item);
    }
    node.append(unresolved,label('p',
      'Existing external invoice PDFs remain on the hotel computer; FortLedger has not verified their numbers or delivered any message.','muted'));
  }catch(error){
    if(activeFolioBooking===id)node.replaceChildren(label('p','Invoice preflight unavailable: '+error.message,'error'));
  }finally{button.disabled=false;}
}
$('#folio-invoice-preflight-refresh').onclick=refreshCheckoutInvoicePreflight;
// Preserve retry identities across folio dialog refreshes until a successful
// API acknowledgment. An ambiguous fetch outcome is NOT proof of failure.
const pendingFolioSettlements=new Map();
const pendingCombinedReviews=new Map(),combinedInFlight=new Set();
// Across reloads only the opaque ID survives. Never cache names, bank
// references or balances in storage. A recovered receipt is an explicit read.
function combinedIntentKey(id){return opaqueIntentKey('combined','folio.write',id);}
function pendingCombinedId(id){
  try{return localStorage.getItem(combinedIntentKey(id));}catch{return null;}
}
const retryableCombined=new Map();
function combinedState(id){
  const key='combined:'+currentUser?.id+':'+id,reference=pendingCombinedId(id);
  const saved=pendingFolioSettlements.get(key);
  const pending=reference&&saved?.body.request_id===reference?saved:null;
  const review=pending?pendingCombinedReviews.get(key):reviewedFolio;
  const retry=retryableCombined.get(key);
  const check=reference&&!pending&&!(retry?.reference===reference&&retry.review===review);
  return {key,reference,pending,review,check};
}
function updateCombinedButton(){
  const button=$('#folio-combined');
  const {key,reference,pending,review,check}=combinedState(activeFolioBooking);
  const accommodationPending=!check&&hasPendingPayment(activeFolioBooking);
  button.disabled=accommodationPending||combinedInFlight.has(key)||!review||
    (!check&&!pending&&(review.combined_due_paise===0||review.status==='cancelled'||Boolean(review.invoice_discrepancy)));
  button.textContent=check?'Check original settlement':accommodationPending?'Recover pending accommodation payment first':
    pending?'Recover original settlement · '+money(review?.combined_due_paise||0):
    'Settle all outstanding · '+money(review?.combined_due_paise||0);
}
function folioSettlementIntent(key,details){
  const serialized=JSON.stringify(details),previous=pendingFolioSettlements.get(key);
  if(previous&&previous.serialized!==serialized)
    throw new Error('A settlement response is uncertain. Retry with the same payment choices, or inspect the ledger before changing them.');
  if(previous)return previous.body;
  const body={...details,request_id:crypto.randomUUID()};
  pendingFolioSettlements.set(key,{serialized,body});
  return body;
}
async function refreshFolio(){
  const bookingId=activeFolioBooking,actorId=currentUser?.id,revision=++folioRefreshRevision;
  const data=await api('/api/bookings/'+bookingId+'/folio');
  if(activeFolioBooking!==bookingId||revision!==folioRefreshRevision||currentUser?.id!==actorId)return;
  reviewedFolio=data;
  $('#folio-name').textContent=data.guest_name;
  $('#folio-summary').textContent='Accommodation due '+money(data.accommodation.due_paise)+
    ' · Restaurant room charges due '+money(data.restaurant_due_paise)+
    ' · Combined due '+money(data.combined_due_paise);
  const changes=$('#folio-adjustments');changes.replaceChildren();
  for(const adjustment of data.adjustments||[]){
    const item=label('div',undefined,'menu-item');
    item.append(label('strong',(adjustment.kind==='credit'?'Credit':'Charge')+
      ' '+money(Math.abs(adjustment.amount_paise))),
      label('small',adjustment.reason+' · '+adjustment.actor_username+
        (adjustment.reference?' · Ref '+adjustment.reference:'')));
    changes.append(item);
  }
  if(!(data.adjustments||[]).length)
    changes.append(label('p','No accommodation adjustments recorded.','muted'));
  $('#folio-adjustment-form').hidden=!can('folio.adjust')||
    !['reserved','checked_in'].includes(data.status);
  const list=$('#folio-room-bills');list.replaceChildren();
  for(const bill of data.bills){
    const row=label('div',undefined,'menu-item');
    const details=label('div');details.append(label('strong','Food bill #'+bill.id),label('small',money(bill.total_paise)+(bill.settlement_id?' · Settled':' · Unsettled')));
    const button=label('button',bill.settlement_id?'Paid':'Settle separately','secondary');
    button.disabled=Boolean(bill.settlement_id);
    button.onclick=async()=>{
      if(currentUser?.id!==actorId||activeFolioBooking!==bookingId)return;
      if(pendingCombinedId(bookingId)){$('#folio-message').textContent='Recover the pending combined settlement before recording a separate food payment.';return;}
      if(!confirm('Record separate payment of '+money(bill.total_paise)+' for food bill #'+bill.id+'?'))return;
      try{
        const key='room:'+actorId+':'+bookingId+':'+bill.id;
        const body=folioSettlementIntent(key,{method:$('#folio-method').value,expected_actor_id:actorId});
        const result=await api('/api/bookings/'+bookingId+'/folio/room-bills/'+bill.id+'/settle',{
          method:'POST',body:JSON.stringify(body)});
        pendingFolioSettlements.delete(key);
        $('#folio-message').textContent=result.already_recorded?
          'Food payment already saved; original settlement recovered.':'Separate food payment saved.';
        await refreshFolio();
      }catch(e){$('#folio-message').textContent='Payment outcome not confirmed: '+e.message+
        '. Check the ledger or retry with unchanged payment details; do not create a second payment.';}
    };
    row.append(details,button);list.append(row);
  }
  if(!data.bills.length)list.append(label('p','No restaurant room charges linked to this guest.','muted'));
  updateCombinedButton();
}
$('#folio-adjustment-form').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget,fields=new FormData(form),bookingId=activeFolioBooking;
  const details={
    kind:String(fields.get('kind')),amount:String(fields.get('amount')),
    reason:String(fields.get('reason')).trim(),reference:String(fields.get('reference')).trim()
  };
  if(!confirm('Record '+details.kind+' of INR '+details.amount+
    ' as an immutable commercial adjustment? The original proforma will remain unchanged.'))return;
  const button=form.querySelector('[type=submit]');button.disabled=true;
  try{
    const key='adjustment:'+bookingId,body=folioSettlementIntent(key,details);
    const result=await api('/api/bookings/'+bookingId+'/folio/adjustments',{
      method:'POST',body:JSON.stringify(body)
    });
    pendingFolioSettlements.delete(key);
    $('#folio-message').textContent=result.already_recorded?
      'Original accommodation adjustment recovered; no duplicate charge recorded.':
      'Reviewed accommodation adjustment recorded.';
    form.reset();
    await load();await refreshFolio();
  }catch(error){
    $('#folio-message').textContent='Adjustment outcome not confirmed: '+error.message+
      '. Retry unchanged details or review the folio before another adjustment.';
  }finally{button.disabled=false;}
};
$('#folio-accommodation-method').onchange=()=>{
  $('#folio-bank-reference-field').hidden=$('#folio-accommodation-method').value!=='bank';
};
$('#close-folio').onclick=()=>$('#folio-dialog').close();
async function refreshSavedCombined(bookingId){
  // The acknowledgment is final even if the next read loses connectivity.
  try{
    await load();
    if(activeFolioBooking===bookingId)await refreshFolio();
  }catch{
    if(activeFolioBooking===bookingId)
      $('#folio-message').textContent+=' Refresh failed. Reopen the folio before taking another payment.';
  }
}
$('#folio-combined').onclick=async()=>{
  const message=$('#folio-message'),bookingId=activeFolioBooking,actorId=currentUser?.id,key='combined:'+actorId+':'+bookingId;
  if(combinedInFlight.has(key))return;
  const {reference,pending,review,check}=combinedState(bookingId);
  if(hasPendingPayment(bookingId)&&!reference){message.textContent='Close the folio and recover the pending accommodation payment before recording a new combined settlement.';return;}
  if(!review||review.booking_id!==bookingId)return;
  const storageKey=combinedIntentKey(bookingId),lock=paymentIntentKey(bookingId);
  if(check){
    combinedInFlight.add(key);updateCombinedButton();
    try{
      await withOpaqueIntent(lock,async()=>{
        const {receipt}=await api('/api/bookings/'+bookingId+'/folio/settle-combined/'+encodeURIComponent(reference));
        if(activeFolioBooking!==bookingId||currentUser?.id!==actorId||reference!==pendingCombinedId(bookingId))return;
        if(receipt){
          acknowledgeOpaqueIntent(storageKey,reference);
          message.textContent='Original combined settlement recovered. Room '+money(receipt.accommodation_paid_paise)+
            ' · Food '+money(receipt.restaurant_paid_paise)+'. No new payment recorded.';
          reviewedFolio=null;
          await refreshSavedCombined(bookingId);
        }else{
          await refreshFolio();
          if(activeFolioBooking!==bookingId)return;
          if(reviewedFolio?.combined_due_paise>0)retryableCombined.set(key,{reference,review:reviewedFolio});
          message.textContent='No matching receipt found. Check the ledger and actual funds before retrying with the same reference.';
        }
      },{readOnly:true});
    }catch(error){
      if(activeFolioBooking===bookingId)message.textContent='Refresh the folio to verify the payment. '+error.message;
    }finally{combinedInFlight.delete(key);if(activeFolioBooking===bookingId)updateCombinedButton();}
    return;
  }
  const details=pending?pending.body:{
    method:$('#folio-method').value,
    accommodation_method:$('#folio-accommodation-method').value,
    bank_reference:$('#folio-bank-reference').value.trim(),
    review_token:review.review_token,expected_actor_id:actorId
  };
  if(!pending&&details.accommodation_method==='bank'&&!/^[A-Za-z0-9/_ .-]{5,80}$/.test(details.bank_reference)){
    message.textContent='Bank transfer needs a reference (5–80 characters) for reconciliation.';return;
  }
  const unpaid=review.bills.filter(b=>!b.settlement_id);
  const split=[
    'Accommodation: '+money(review.accommodation.due_paise)+' via '+details.accommodation_method.toUpperCase()+
      (details.accommodation_method==='bank'?' (reference '+details.bank_reference+')':''),
    'Restaurant: '+money(review.restaurant_due_paise)+' via '+details.method.toUpperCase(),
    ...unpaid.map(b=>'  Food bill #'+b.id+': '+money(b.total_paise)),
    'Total: '+money(review.combined_due_paise)
  ].join('\n');
  if(!confirm((pending?'Recover the original settlement request (no new payment will be inferred)?':
    reference?'Retry with the same reference? Check the ledger and confirm these exact payments.':
    'Record these exact received payments?')+'\n'+split))return;
  combinedInFlight.add(key);updateCombinedButton();
  try{
    const result=await withOpaqueIntent(lock,async()=>{
      if(localStorage.getItem(storageKey)!==reference||localStorage.getItem(lock))
        throw new Error('A payment changed in another tab. Refresh the folio before continuing.');
      const body=pending?pending.body:{...details,request_id:reference||retainOpaqueIntent(storageKey)};
      pendingFolioSettlements.set(key,{body});
      pendingCombinedReviews.set(key,review);
      retryableCombined.delete(key);
      const receipt=await api('/api/bookings/'+bookingId+'/folio/settle-combined',{
        method:'POST',body:JSON.stringify(body)});
      acknowledgeOpaqueIntent(storageKey,body.request_id);
      return receipt;
    });
    pendingFolioSettlements.delete(key);pendingCombinedReviews.delete(key);
    if(activeFolioBooking===bookingId){
      message.textContent=result.already_recorded?
        'Original combined settlement recovered; no second payment recorded.':
        'Combined payment saved. No duplicate charges recorded.';
      reviewedFolio=null;
    }
    await refreshSavedCombined(bookingId);
  }catch(e){
    if(e.httpStatus===409&&e.code==='FOLIO_REVIEW_STALE'){
      // Retain the identity until a fresh explicit review: a previously delayed request may still complete.
      const retained=pendingFolioSettlements.get(key)?.body.request_id;
      pendingFolioSettlements.delete(key);pendingCombinedReviews.delete(key);
      if(activeFolioBooking===bookingId){
        message.textContent=e.message+' Confirm the new split before attempting another settlement.';
        reviewedFolio=null;
        try{await refreshFolio();if(retained&&reviewedFolio?.combined_due_paise>0)retryableCombined.set(key,{reference:retained,review:reviewedFolio});}catch{message.textContent+=' Refresh failed. Reopen the folio to review.';}
      }
    }else if(activeFolioBooking===bookingId){
      message.textContent='Payment outcome not confirmed: '+e.message+
        '. Inspect the folio or recover the original request before recording another payment.';
    }
  }finally{combinedInFlight.delete(key);if(activeFolioBooking===bookingId)updateCombinedButton();}
};

async function refreshHotelLogo(){
  const current=await api('/api/settings/logo');
  const image=$('#hotel-logo-preview');
  image.hidden=!current.active;
  if(current.active)image.src='/api/settings/logo/image?changed='+encodeURIComponent(current.active.sha256);
}
$('#hotel-logo-upload').onclick=async()=>{
  const file=$('#hotel-logo-file').files[0],message=$('#hotel-logo-message');
  if(!file){message.textContent='Choose a hotel logo first.';return;}
  if(!['image/png','image/jpeg'].includes(file.type)||file.size>800*1024){
    message.textContent='Choose a PNG or JPEG smaller than 800 KB.';return;
  }
  const button=$('#hotel-logo-upload');button.disabled=true;
  try{
    const base64=await new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(String(reader.result).split(',')[1]);
      reader.onerror=()=>reject(new Error('Unable to read the logo'));
      reader.readAsDataURL(file);
    });
    await api('/api/settings/logo',{method:'POST',body:JSON.stringify({mime:file.type,base64})});
    await refreshHotelLogo();
    message.textContent='Logo saved. New invoices will preserve this branding.';
  }catch(error){message.textContent=error.message;}
  finally{button.disabled=false;}
};
async function refreshGstReadiness(){
  const target=$('#gst-readiness-results'),button=$('#gst-readiness-refresh');
  if(!can('tax.review')||!['owner','manager'].includes(currentUser?.role))return;
  target.replaceChildren();button.disabled=true;
  try{
    const report=await api('/api/tax/readiness');
    target.append(label('p',report.completed_local_fields+' of '+report.required_local_fields+
      ' supplier configuration checks complete. Legal issuance remains DISABLED.'));
    const localList=label('ul');
    for(const check of report.checks)
      localList.append(label('li',(check.complete?'Present: ':'Missing: ')+check.label));
    target.append(localList,label('h4','Accountant approvals still required'));
    const pending=label('ul');
    for(const item of report.accountant_reviews)pending.append(label('li',item));
    target.append(pending);
  }catch(error){target.append(label('p',error.message,'error'));}
  finally{button.disabled=false;}
}
$('#gst-readiness-refresh').onclick=refreshGstReadiness;
$('#business-form').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget,message=$('#settings-message'),button=form.querySelector('[type=submit]');
  button.disabled=true;message.textContent='';
  try{
    const body=Object.fromEntries(new FormData(form));
    businessSettings=await api('/api/settings/business',{method:'PUT',body:JSON.stringify(body)});
    message.textContent='Saved successfully';
    if($('#gst-readiness').open)void refreshGstReadiness();
  }catch(e){message.textContent=e.message;}
  finally{button.disabled=false;}
};
$('#logout').onclick=async()=>{
  try{await api('/api/auth/logout',{method:'POST',body:'{}'});window.location.href='/login.html';}
  catch(e){alert(e.message);}
};
$('#new-booking').onclick=openNew;
$('#close-dialog').onclick=closeBookingEditor;
$('#cancel-dialog').onclick=closeBookingEditor;
$('#category-select').onchange=()=>{updateRoomOptions();updatePreview();};
$('#room-assignment-list').onchange=()=>{
  delete $('#booking-form').dataset.pendingRequestId;
  updatePreview();
};
$('#booking-form').oninput=event=>{
  if(!editingId&&event.target.name)delete event.currentTarget.dataset.pendingRequestId;
  updatePreview();
};
$('#booking-form').onchange=event=>{
  if(!editingId&&event.target.name)delete event.currentTarget.dataset.pendingRequestId;
};
$('#search').oninput=renderBookings;
$('#booking-status-filter').onchange=renderBookings;
$('#booking-work-filter').onchange=renderBookings;
for(const button of document.querySelectorAll('[data-booking-queue]')){
  button.onclick=()=>{
    $('#booking-work-filter').value=button.dataset.bookingQueue;
    $('#booking-status-filter').value='all';
    $('#search').value='';
    renderBookings();
  };
}
$('#booking-clear-filters').onclick=()=>{
  $('#booking-status-filter').value='all';$('#booking-work-filter').value='all';
  $('#search').value='';renderBookings();
};
$('#calendar-mode').onclick=()=>setCalendarMode(calendarMode==='week'?'month':'week');
$('#week-prev').onclick=()=>{weekStart=calendarMode==='month'?new Date(weekStart.getFullYear(),weekStart.getMonth()-1,1):addDays(weekStart,-7);renderCalendar();};
$('#week-next').onclick=()=>{weekStart=calendarMode==='month'?new Date(weekStart.getFullYear(),weekStart.getMonth()+1,1):addDays(weekStart,7);renderCalendar();};
$('#week-today').onclick=()=>{weekStart=new Date();weekStart=addDays(weekStart,-((weekStart.getDay()+6)%7));renderCalendar();};
$('#backup-button').onclick=()=>{window.location.href='/api/backup';};
$('#booking-form').onsubmit=async e=>{
  e.preventDefault();
  if(bookingSavePending)return;
  const form=e.currentTarget, data=Object.fromEntries(new FormData(form));
  data.room_ids=[...document.querySelectorAll('#room-assignment-list input:checked')].map(x=>Number(x.value));
  const allocationOnly=editingBookingReview?.allocationOnly;
  const draftError=allocationOnly?(data.room_ids.length<=editingBookingReview.roomIds.length||data.room_ids.length>editingBookingReview.roomsCount?'Add compatible physical rooms without releasing already assigned rooms.':''):bookingDraftError(data,data.room_ids.length);
  if(draftError){setMessage(draftError);return;}
  if(!editingId&&Number(data.amount_paid)>0&&!['cash','upi','card','bank'].includes(data.advance_method)){
    setMessage('Choose the advance payment method before saving.');return;
  }
  if(editingId!==null&&editingBookingReview?.status==='checked_in'){
    if(data.room_ids.length!==Number(data.rooms_count)){
      setMessage('Checked-in bookings must keep all booked rooms physically assigned.');return;
    }
    const oldRooms=editingBookingReview.roomIds;
    const changed=oldRooms.length!==data.room_ids.length||data.room_ids.some(id=>!oldRooms.includes(id));
    if(changed){
      if(!confirm('Confirm this physical room change for the checked-in guest. Any released room will be marked dirty for cleaning.'))return;
      data.acknowledge_room_change=true;
    }
  }
  const submit=$('#booking-submit');
  bookingSavePending=true;submit.disabled=true;
  const editing=editingId!==null;
  if(!editing){
    const request_id=form.dataset.pendingRequestId||crypto.randomUUID();
    form.dataset.pendingRequestId=request_id;
    data.request_id=request_id;
  }else{
    if(allocationOnly)data.mode='allocate';
    data.expected_edit_token=editingBookingReview?.token;
    data.expected_actor_id=editingBookingReview?.actorId;
  }
  let savedBookingId=null;
  try{
    if(editing)await api('/api/bookings/'+editingId,{method:'PATCH',body:JSON.stringify(data)});
    else{
      const saved=await api('/api/bookings',{method:'POST',body:JSON.stringify(data)});
      savedBookingId=saved.id;
    }
    delete form.dataset.pendingRequestId;
    captureBookingBaseline();
    $('#booking-dialog').close();
  }catch(error){
    if(!editing&&error instanceof TypeError&&data.request_id){
      // The server may have committed the booking before the network dropped
      // its response. A read-only UUID lookup is definitive and avoids a
      // second room hold or a second payment attempt.
      try{
        const receipt=await api('/api/bookings/request/'+encodeURIComponent(data.request_id));
        if(receipt.recorded){
          delete form.dataset.pendingRequestId;
          captureBookingBaseline();
          $('#booking-dialog').close();
          try{await load();}
          catch(refreshError){
            alert('Booking #'+receipt.id+' was saved, but refreshing failed: '+refreshError.message+
              '. Reload the ledger; do not create another booking.');
            return;
          }
          if(invoiceBookingAfterCreate){
            invoiceBookingAfterCreate=false;
            const saved=bookings.find(b=>b.id===receipt.id);
            if(saved)createInvoice(saved);
          }
          alert('Booking #'+receipt.id+' was saved successfully. The network response was lost, but the original booking was confirmed.');
          return;
        }
        if(receipt.deleted){
          setMessage('This booking request was deleted by the owner. Review the ledger before starting a new booking.');
          return;
        }
        setMessage('The server is reachable, but has no booking under this request ID yet. '+
          'Review the ledger before retrying; unchanged details reuse the same request ID.');
        return;
      }catch(lookupError){
        setMessage('Cannot confirm booking because the local server is unreachable ('+
          error.message+'). Check that FortLedger is still running, reconnect or reopen '+
          window.location.origin+', then check the ledger. Retry only unchanged details '+
          'with this same request ID. Verification: '+lookupError.message);
        return;
      }
    }
    setMessage(editing?'Booking update was not confirmed: '+error.message:
      'Booking creation not confirmed: '+error.message+
      '. Retry unchanged details with the same request ID or review the ledger first.');
    return;
  }finally{
    bookingSavePending=false;submit.disabled=false;
  }
  try{
    await load();
    if(savedBookingId&&invoiceBookingAfterCreate){
      invoiceBookingAfterCreate=false;
      const booking=bookings.find(b=>b.id===savedBookingId);
      if(booking)createInvoice(booking);
    }
  }catch(error){alert('Booking saved, but refreshing failed: '+error.message+
    '. Reload to view the saved reservation.');}
};
$('#refresh-workspace').onclick=async()=>{
  const button=$('#refresh-workspace'),status=$('#refresh-message');
  button.disabled=true;status.textContent='Refreshing current hotel records…';
  try{
    const complete=await load();
    status.textContent=complete?'Hotel records refreshed.':'A newer refresh is replacing this one.';
  }catch(error){
    status.textContent='Could not refresh: '+error.message+
      '. Existing data may be outdated. Check connection before taking further action.';
  }finally{button.disabled=false;}
};
window.addEventListener('online',()=>{void probeServerConnection();});
window.addEventListener('offline',()=>setConnectionStatus('lost'));
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden){void probeServerConnection();refreshOwnerUpdateNotice();refreshVisibleDesk();}
});
// Lightweight read-only connectivity check; never queues or replays financial writes.
setInterval(()=>{if(!document.hidden)void probeServerConnection();},45000);
setInterval(()=>{if(!document.hidden)refreshOwnerUpdateNotice();},6*60*60*1000);
applyWorkspaceView();
void probeServerConnection();
load().catch(e=>{
  $('#refresh-message').textContent='Unable to load hotel records. Check the connection and select Refresh. '+e.message;
});
