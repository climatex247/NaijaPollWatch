(() => {
'use strict';
const $=id=>document.getElementById(id),status=$('profileStatus');
const setStatus=(m,b=false)=>{status.textContent=m;status.style.color=b?'#991b1b':'#166534';};
const fill=(s,items,label)=>{s.replaceChildren(new Option(label,''));(items||[]).forEach(x=>s.add(new Option(x.name,x.code)));s.disabled=!(items||[]).length;};
let current=null;
async function loadStates(){const d=await NPW_API.get('/api/geo/states');fill($('state'),d.states,'Select state');}
async function loadProfile(){
 try{
  const d=await NPW_API.get('/api/members/profile');current=d.profile;const p=current;
  $('profileSummary').replaceChildren();
  [['Membership ID',p.membership_id],['Full name',p.full_name],['Phone',p.phone],['Category',p.membership_category],['State',p.state],['LGA',p.lga],['Ward',p.ward],['Polling unit',p.polling_unit]].forEach(([k,v])=>{const el=document.createElement('p');el.textContent=k+': '+(v||'Not available');$('profileSummary').append(el);});
  $('fullName').value=p.full_name||'';$('phone').value=p.phone||'';$('category').value=p.membership_category||'';
  if(p.state_code){$('state').value=p.state_code;const lg=await NPW_API.get('/api/geo/lgas?stateCode='+encodeURIComponent(p.state_code));fill($('lga'),lg.lgas,'Select LGA');$('lga').value=p.lga_code||'';const wd=await NPW_API.get('/api/geo/wards?stateCode='+encodeURIComponent(p.state_code)+'&lgaCode='+encodeURIComponent(p.lga_code));fill($('ward'),wd.wards,'Select ward');$('ward').value=p.ward_code||'';const pu=await NPW_API.get('/api/geo/polling-units?stateCode='+encodeURIComponent(p.state_code)+'&lgaCode='+encodeURIComponent(p.lga_code)+'&wardCode='+encodeURIComponent(p.ward_code));fill($('pollingUnit'),pu.pollingUnits,'Select polling unit');$('pollingUnit').value=p.polling_unit_code||'';}
 }catch(e){$('profileSummary').textContent=e.message;setStatus('Could not load profile. If you are a new member, complete registration first.',true);}
}
$('state').addEventListener('change',async()=>{fill($('lga'),[],'Select LGA');fill($('ward'),[],'Select ward');fill($('pollingUnit'),[],'Select polling unit');if(!$('state').value)return;try{const d=await NPW_API.get('/api/geo/lgas?stateCode='+encodeURIComponent($('state').value));fill($('lga'),d.lgas,'Select LGA');}catch(e){setStatus(e.message,true);}});
$('lga').addEventListener('change',async()=>{fill($('ward'),[],'Select ward');fill($('pollingUnit'),[],'Select polling unit');if(!$('lga').value)return;try{const d=await NPW_API.get('/api/geo/wards?stateCode='+encodeURIComponent($('state').value)+'&lgaCode='+encodeURIComponent($('lga').value));fill($('ward'),d.wards,'Select ward');}catch(e){setStatus(e.message,true);}});
$('ward').addEventListener('change',async()=>{fill($('pollingUnit'),[],'Select polling unit');if(!$('ward').value)return;try{const d=await NPW_API.get('/api/geo/polling-units?stateCode='+encodeURIComponent($('state').value)+'&lgaCode='+encodeURIComponent($('lga').value)+'&wardCode='+encodeURIComponent($('ward').value));fill($('pollingUnit'),d.pollingUnits,'Select polling unit');}catch(e){setStatus(e.message,true);}});
$('profileForm').addEventListener('submit',async e=>{e.preventDefault();const b=e.submitter;b.disabled=true;try{const body={fullName:$('fullName').value.trim(),phone:$('phone').value.trim(),category:$('category').value,stateCode:$('state').value,lgaCode:$('lga').value,wardCode:$('ward').value,pollingUnitCode:$('pollingUnit').value};const d=await NPW_API.post('/api/members/profile',body);current=d.profile;setStatus(d.message||'Profile saved.');await loadProfile();}catch(err){setStatus(err.message,true);}finally{b.disabled=false;}});
if(!window.NPW_API){setStatus('API client unavailable.',true);return;}loadStates().then(loadProfile).catch(e=>setStatus(e.message,true));
})();