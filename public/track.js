const e=value=>String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const hkTime = new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Hong_Kong',dateStyle:'medium',timeStyle:'short'});
function formatted(value) { const date=new Date(value); return Number.isNaN(date.getTime())?'':hkTime.format(date)+' HKT'; }
export function trackForm(prefill) {
  return '<section class="tracking-page"><header><p class="eyebrow">BUYER WORKSPACE</p><h1>Track your project.</h1>'+
    '<p>Enter the project number from your confirmation and the email you used to submit your brief or order your sample.</p></header>'+
    '<form id="track-form" class="panel form"><label>Project number<input name="number" autocapitalize="characters" autocomplete="off" required maxlength="25" placeholder="FL-2026-1103-0847" value="'+e(prefill)+'"></label>'+
    '<label>Project email<input name="email" type="email" required maxlength="200" autocomplete="email" placeholder="you@brand.com"></label>'+
    '<div class="full"><button type="submit" class="button">View Status</button><p class="error" id="track-error" role="alert"></p></div></form>'+
    '<div id="track-result" aria-live="polite"></div></section>';
}
export function renderTrackedProject(project) {
  const details=Object.entries({Style:project.details.style,Colour:project.details.colour,
    Quantity:project.details.quantity,'Fabric weight':project.details.weight,Wash:project.details.wash,Decoration:project.details.logo})
    .filter(([,value])=>value).map(([name,value])=>'<div><dt>'+e(name)+'</dt><dd>'+e(value)+'</dd></div>').join('');
  const stages=project.timeline.map(step=>{
    const statusLabel={done:'Completed',current:'Current stage',pending:'Upcoming',unrecorded:'No milestone recorded'}[step.state];
    const parcel=step.tracking;
    return '<li class="track-step '+e(step.state)+'" '+(step.state==='current'?'aria-current="step"':'')+'>'+
      '<span class="track-dot" aria-hidden="true">'+(step.state==='done'?'✓':'')+'</span><div><h3>'+e(step.label)+'</h3>'+
      '<p class="track-meta">'+e(statusLabel)+(step.at?' · '+e(formatted(step.at)):'')+'</p>'+
      (['done','current'].includes(step.state)?'<p>'+e(step.description)+'</p>':'')+
      (step.estimated?'<p>Estimated '+e(step.estimated)+'</p>':'')+
      (parcel?'<p>'+e(parcel.carrier)+' · '+e(parcel.number)+(parcel.url?' · <a class="plain-link" target="_blank" rel="noopener noreferrer" href="'+e(parcel.url)+'">Track shipment</a>':'')+'</p>':'')+
      '</div></li>';
  }).join('');
  const support=project.supportEmail?'<p><a class="plain-link" href="mailto:'+e(project.supportEmail)+'">'+e(project.supportEmail)+'</a></p>':
    '<p>For help, reply to your project confirmation or <a class="plain-link" href="#quote">contact the studio</a>.</p>';
  return '<section class="panel track-overview"><p class="eyebrow">'+e(project.number)+'</p><h2>'+e(project.title)+'</h2>'+
    '<p class="track-status">'+e(project.status.label)+'</p>'+
    (project.estimated?'<p>Estimated milestone · '+e(project.estimated)+'</p>':'')+
    '<dl class="track-details">'+details+'</dl></section><div class="workspace-grid">'+
    '<section class="panel"><h2>Project timeline</h2><ol class="track-timeline">'+stages+'</ol></section>'+
    '<aside class="panel"><h2>What happens next</h2><p>'+e(project.next)+'</p>'+support+
    '<p class="muted">Use the private project link from your confirmation to access shared files, quotations and approvals.</p></aside></div>';
}

