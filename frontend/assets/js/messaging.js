(() => {
'use strict';
const $=id=>document.getElementById(id);
let activeConversation=null, conversations=[], currentUserId=null;
let avatarUrls={};
async function loadAvatarUrls(ids){const userIds=[...new Set((ids||[]).filter(Boolean).map(String))];if(!userIds.length)return;try{const d=await NPW_API.post('/api/members/profile/photos',{userIds});avatarUrls={...avatarUrls,...(d.photos||{})};}catch(e){console.warn('Member photos unavailable:',e.message);}}
function avatar(userId,name){const wrap=node('span','', 'member-avatar-wrap');const img=document.createElement('img');img.alt='';img.width=38;img.height=38;img.style.cssText='width:38px;height:38px;border-radius:50%;object-fit:cover;background:#e2e8f0;vertical-align:middle;margin-right:9px';img.src=avatarUrls[String(userId)]||'data:image/svg+xml;charset=utf-8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="38" height="38"><circle cx="19" cy="19" r="19" fill="#cbd5e1"/><circle cx="19" cy="14" r="7" fill="#64748b"/><path d="M5 37c1-9 6-13 14-13s13 4 14 13" fill="#64748b"/></svg>');img.onerror=()=>{img.onerror=null;};wrap.append(img);return wrap;}
const node=(tag,text,cls)=>{const n=document.createElement(tag);n.textContent=text||'';if(cls)n.className=cls;return n;};
function status(msg){$('messageStatus').textContent=msg||'';}
function switchTab(tab){['chats','friends','requests','find'].forEach(t=>{$(t+'Panel').hidden=t!==tab;document.querySelector('[data-tab="'+t+'"]').classList.toggle('active',t===tab);});if(tab==='friends'||tab==='requests')loadFriends();}
document.querySelectorAll('[data-tab]').forEach(b=>b.addEventListener('click',()=>switchTab(b.dataset.tab)));
$('newConversation').addEventListener('submit',async e=>{
 e.preventDefault();
 const input=$('participantId'),participantId=input.value.trim();
 if(!participantId){status('Enter a valid member ID.');return;}
 const button=e.submitter;
 if(button)button.disabled=true;
 try{
  const result=await NPW_API.post('/api/messages/conversations',{participantId});
  if(!result.conversationId)throw new Error('The server did not return a conversation.');
  input.value='';
  await loadConversations();
  switchTab('chats');
  await openConversation(result.conversationId,'Conversation');
  status('Conversation ready. You can now send a message.');
 }catch(error){status(error.message||'Could not start the conversation.');}
 finally{if(button)button.disabled=false;}
});
async function loadConversations(){
 try{const d=await NPW_API.get('/api/messages/conversations');conversations=d.conversations||[];currentUserId=d.currentUserId||currentUserId;await loadAvatarUrls(conversations.map(x=>x.other_user_id));const list=$('conversationList');list.replaceChildren();if(!conversations.length){list.textContent='No conversations yet. Find a member and send a friend request to connect.';return;}
 conversations.forEach(c=>{const item=node('button','','conversation');item.type='button';item.append(avatar(c.other_user_id,c.other_member_name),node('span',(c.other_member_name||'Member')+' · '+(c.last_message||'Conversation started')));if(c.id===activeConversation)item.classList.add('active');item.addEventListener('click',()=>openConversation(c.id,c.other_member_name));list.append(item);});
 }catch(e){$('conversationList').textContent=e.message;}
}
async function openConversation(id,name){activeConversation=id;$('chatTitle').textContent=name||'Conversation';$('chatMessages').replaceChildren();await loadConversations();try{const d=await NPW_API.get('/api/messages/conversations/'+encodeURIComponent(id)+'/messages');const box=$('chatMessages');box.replaceChildren();(d.messages||[]).forEach(m=>box.append(node('div',m.body,m.sender_id===currentUserId?'bubble mine':'bubble')));box.scrollTop=box.scrollHeight;}catch(e){status(e.message);}}
$('messageForm').addEventListener('submit',async e=>{e.preventDefault();if(!activeConversation){status('Select a conversation first.');return;}const input=$('messageInput'),body=input.value.trim();if(!body)return;try{await NPW_API.post('/api/messages/conversations/'+encodeURIComponent(activeConversation)+'/messages',{body});input.value='';status('Message sent.');await openConversation(activeConversation,$('chatTitle').textContent);}catch(err){status(err.message);}});
async function loadFriends(){try{const d=await NPW_API.get('/api/messages/friends');await loadAvatarUrls([...(d.friends||[]),...(d.incoming||[]),...(d.outgoing||[])].map(x=>x.user_id));const f=$('friendsList');f.replaceChildren();if(!d.friends.length)f.textContent='Your friends list is empty. Use Find members to connect.';d.friends.forEach(m=>{const row=node('div','', 'member-row');row.append(avatar(m.user_id,m.full_name),node('strong',m.full_name),node('p',(m.membership_id||'')+' · '+[m.state,m.lga].filter(Boolean).join(', ')));const b=node('button','Message');b.type='button';b.addEventListener('click',async()=>{try{const x=await NPW_API.post('/api/messages/conversations',{participantId:m.user_id});await loadConversations();switchTab('chats');await openConversation(x.conversationId,m.full_name);}catch(e){status(e.message);}});row.append(b);f.append(row);});
 const incoming=$('incomingRequests'),outgoing=$('outgoingRequests');incoming.replaceChildren();outgoing.replaceChildren();if(!d.incoming.length)incoming.textContent='No incoming requests.';d.incoming.forEach(r=>{const row=node('div','','member-row');row.append(avatar(r.user_id,r.full_name),node('span',r.full_name+' · '+r.membership_id));['accept','decline'].forEach(action=>{const b=node('button',action==='accept'?'Accept':'Decline');b.type='button';b.addEventListener('click',async()=>{try{await NPW_API.patch('/api/messages/friends/requests/'+r.id,{action});await loadFriends();}catch(e){status(e.message);}});row.append(b);});incoming.append(row);});
 if(!d.outgoing.length)outgoing.textContent='No sent requests.';d.outgoing.forEach(r=>{const row=node('div','','member-row');row.append(avatar(r.user_id,r.full_name),node('span',r.full_name+' · '+r.membership_id));const b=node('button','Cancel request');b.type='button';b.addEventListener('click',async()=>{try{await NPW_API.patch('/api/messages/friends/requests/'+r.id,{action:'cancel'});await loadFriends();}catch(e){status(e.message);}});row.append(b);outgoing.append(row);});
 }catch(e){$('friendsList').textContent=e.message;}}
$('memberSearch').addEventListener('submit',async e=>{e.preventDefault();const q=$('memberQuery').value.trim();if(q.length<2)return;const box=$('memberResults');box.textContent='Searching…';try{const d=await NPW_API.get('/api/messages/members/search?q='+encodeURIComponent(q));await loadAvatarUrls((d.members||[]).map(x=>x.user_id));box.replaceChildren();if(!d.members.length){box.textContent='No matching members found.';return;}d.members.forEach(m=>{const row=node('div','', 'member-row');row.append(avatar(m.user_id,m.full_name),node('strong',m.full_name),node('p',(m.membership_id||'')+' · '+[m.state,m.lga].filter(Boolean).join(', ')));const messageButton=node('button','Message');messageButton.type='button';messageButton.addEventListener('click',async()=>{messageButton.disabled=true;try{const x=await NPW_API.post('/api/messages/conversations',{participantId:m.user_id});if(!x.conversationId)throw new Error('The server did not return a conversation.');await loadConversations();switchTab('chats');await openConversation(x.conversationId,m.full_name);status('Conversation ready. You can now send a message.');}catch(err){status(err.message||'Could not open this conversation.');}finally{messageButton.disabled=false;}});const b=node('button','Send friend request');b.type='button';b.addEventListener('click',async()=>{b.disabled=true;try{const x=await NPW_API.post('/api/messages/friends/requests',{recipientId:m.user_id});b.textContent=x.message||'Request sent';}catch(err){b.disabled=false;status(err.message);}});row.append(messageButton,b);box.append(row);});}catch(err){box.textContent=err.message;}});
if(!window.NPW_API){status('API client unavailable.');return;}loadConversations();switchTab('chats');
})();