import './style.css';
import './archive/style.css';
import { sessionDurationFor, sessionTimeMarkup } from './archive/presentation.js';
import { ArchiveUI } from './archive/ui.js';
import { sharingSource, sharingVersions, shareOperationId, sharedCopyValue, latestPractice } from './practice-view.js';
import { audibleSeconds, estimateUploadActivity, rms } from './audio-activity.js';
import { canLike, practicePoints } from './practice-points.js';
import { CrosspostService } from './crosspost.js';
import {createIcons,ArrowRight,ArrowUpRight,AudioLines,Check,CheckCheck,ChevronRight,Headphones,Heart,House,Link,LockKeyhole,LogOut,MessageCircle,Mic,Music2,Pause,Play,Plus,Search,Share2,Square,Trash2,Upload,UserRound,UserRoundPlus,UsersRound,Video,X} from 'lucide';
const icons={ArrowRight,ArrowUpRight,AudioLines,Check,CheckCheck,ChevronRight,Headphones,Heart,House,Link,LockKeyhole,LogOut,MessageCircle,Mic,Music2,Pause,Play,Plus,Search,Share2,Square,Trash2,Upload,UserRound,UserRoundPlus,UsersRound,Video,X};
import {Repository,graffiti,seedDemo,readPublic,readPublicMedia} from './store.js';
import {byNewest,friendsFrom,pendingRequests,eligiblePost,validateMedia,safeText as e,MAX_SECONDS} from './domain.js';
const workspace=window.parent!==window?window.parent.gtWorkspace:null;
const standalone = import.meta.env.MODE === 'standalone';
const app=document.querySelector('#app'), overlays=document.querySelector('#overlays');
let accountEpoch=0;


const state={repo:null,session:null,demo:false,objects:[],page:'home',loading:false,error:'',filter:'all'};
let focusReturn=null,modalCleanup=null,activePlayer=null,refreshTimer=null,toastTimer;
const mediaCache=new Map();
const icon=(name,cls='')=>`<i data-lucide="${name}" class="icon ${cls}" aria-hidden="true"></i>`;
const brand=()=>`<span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i><i></i></span>ThisTake<span style="color:#7c8d59">.</span>`;
const me=()=>state.session?.actor;
const ownProfile=()=>profile(me());
function profile(actor){return state.objects.filter(o=>o.actor===actor&&o.value.type==='profile').sort(byNewest)[0]?.value||{name:actor===me()?'Your name':'A fellow musician',instrument:''}}
const settings=()=>state.objects.filter(o=>o.actor===me()&&o.value.type==='settings').sort(byNewest)[0]?.value||{};
const blocked=()=>settings().blocked||[];
const friends=()=>friendsFrom(state.objects,me(),blocked());
const ownEntries=()=>state.objects.filter(o=>o.actor===me()&&o.value.type==='practice').sort(byNewest);
const shared=()=>state.objects.filter(o=>eligiblePost(o,me(),friends(),blocked())&&!hidden().includes(o.url)).sort(byNewest);
const hidden=()=>settings().hidden||[];
const pointsFormatter = new Intl.NumberFormat();
let points;
const archive = new ArchiveUI({
  state: () => state, friends, blocked, profile: ownProfile,
  showModal, closeModal, stopPlayback, toast, refresh,
  setModalCleanup: cleanup => { modalCleanup = cleanup; },
  library: () => { state.page = 'practice'; render(); },
  publicLink: url => linkTo('post', url),
});
function pointsLabel(value) {
  return `${pointsFormatter.format(value)} ${value === 1 ? 'point' : 'points'}`;
}
function sessionPoints(row) {
  const value = points.bySession.get(row.url);
  return value === undefined ? '' : `<span class="practice-points">${pointsLabel(value)}</span>`;
}
function likeButton(row) {
  if (!canLike(row, me())) return '';
  const liked = state.objects.some(like => like.actor === me() && like.value.type === 'like' &&
    like.value.post === row.url && like.value.createdAt >= row.value.createdAt);
  return `<button class="text-btn like-button" data-like-post="${e(row.url)}" aria-pressed="${liked}">${icon('heart')}Like</button>`;
}
const date=t=>new Date(t).toLocaleDateString(undefined,{month:'short',day:'numeric'});
const duration=t=>`${Math.floor((t||0)/60)}:${String(Math.round(t||0)%60).padStart(2,'0')}`;
function avatar(actor,name){const p=profile(actor),n=name||p.name;const css=actor?.includes('maya')?'maya':actor?.includes('leo')?'leo':actor?.includes('nia')?'nia':'';const initial=n.split(/\s+/).map(s=>s[0]).slice(0,2).join('');const url=p.avatar;return `<span class="avatar ${css}">${url&&/^https:\/\//.test(url)?`<img src="${e(url)}" alt="" referrerpolicy="no-referrer">`:e(initial)}</span>`}
function wave(seed=1){return `<div class="waveform" aria-hidden="true">${Array.from({length:63},(_,i)=>`<i style="height:${5+Math.abs(Math.sin(i*2.37+seed)*Math.cos(i*.37))*28}px"></i>`).join('')}</div>`}
function refreshIcons(){createIcons({icons,attrs:{'stroke-width':1.7}})}
function toast(message){const el=document.querySelector('#toast');el.textContent=message;el.classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('visible'),4200)}
function errorText(error){return error?.message||'Something interrupted that action. Please try again.'}
function linkTo(key,value){const u=new URL(location.href);u.search='';u.searchParams.set(key,value);return u.href}
async function copy(text){try{await navigator.clipboard.writeText(text);toast('Link copied')}catch{showModal('Copy link',`<p>Select and copy this link.</p><input readonly aria-label="Link" value="${e(text)}">`);overlays.querySelector('input').select()}}
function render(){
  if(!state.session){renderLogin();return}
  points = practicePoints(state.objects, me(), blocked());
  const p=ownProfile(),pending=pendingRequests(state.objects,me(),blocked()).filter(o=>o.value.target===me()).length;
  app.innerHTML=`<div class="shell"><aside class="sidebar"><a href="${location.pathname}" class="brand" aria-label="ThisTake home">${brand()}</a><div class="brand-sub">Practice, in progress</div><nav class="nav" aria-label="Main navigation">${[['home','house','Home'],['practice','audio-lines','My Practice'],['profile','user-round','Profile']].map(([id,ic,label])=>`<button data-page="${id}" class="${state.page===id?'active':''}" ${state.page===id?'aria-current="page"':''}>${icon(ic)}${label}</button>`).join('')}</nav><button class="primary" data-action="record" aria-label="Log practice">${icon('plus')}<span class="label">Log practice</span></button><div class="sidebar-bottom"><button class="account" data-page="profile">${avatar(me())}<span><strong>${e(p.name)}</strong><span class="small muted">${state.demo?'Demo workspace':'Your musical journey'}</span></span>${icon('chevron-right')}</button></div></aside><main class="main">${state.demo?'<div class="demo-banner">Demo workspace · recordings stay in this browser<button data-action="login">Use real Graffiti account ↗</button></div>':''}<header class="topbar"><span class="crumb">Your space / <span class="muted">${{home:'Home',practice:'My Practice',profile:'Profile'}[state.page]}</span></span><span class="brand mobile-brand">${brand()}</span><div class="top-actions"><span class="pill"><i></i>A little better, together</span><button data-page="profile" aria-label="Open profile">${avatar(me())}</button></div></header><div class="content">${archive.reminderMarkup()}${state.page==='home'?home(p,pending):state.page==='practice'?library():profilePage(p)}</div></main></div>`;
  if(overlays.children.length)document.querySelector('.shell')?.setAttribute('inert','');
  refreshIcons();
}
function home(p,pending){const feed=shared(),latest=latestPractice(state.objects,archive.rows,me());return `<div class="heading"><div><h1>Your practice room</h1><p>Good to see you, ${e(p.name.split(' ')[0])}. Make a little music.</p></div><button class="outline" data-action="friends">${icon('users-round')}Friends <span class="count">${friends().length}</span>${pending?'<span class="dot" aria-label="Pending requests"></span>':''}</button></div><div class="columns"><section><div class="hero"><div class="hero-copy"><div class="eyebrow">For the love of playing</div><h2>Big things start<br>with a little practice.</h2><p>A rough take. A favorite song. A moment worth keeping. This is your space.</p><button class="primary" data-action="record">${icon('plus')}Log a practice</button></div><div class="hero-art" aria-hidden="true"><span class="music-note">♪</span><div class="record-disc"></div></div></div><div class="section-head"><h2>From your friends</h2><span class="muted">Latest first <span aria-hidden="true">↓</span></span></div>${state.loading?'<div class="loading" role="status">Tuning in to your practice room…</div>':state.error?`<div class="error" role="alert">${e(state.error)} <button class="text-btn" data-action="refresh">Try again</button></div>`:feed.length?feed.map(postCard).join('')+`<div class="end">${icon('check-check')}You’re all caught up. Time to make some music.</div>`:empty(friends().length?'The room is quiet, for now':'Music is better with friends',friends().length?'Your friends’ shared recordings will appear here. In the meantime, save a little practice of your own.':'Invite a friend to share the small wins, the rough takes, and everything in between.',friends().length?'record':'friends',friends().length?'Log practice':'Find a friend')}</section><aside class="right-column"><div class="side-card"><div class="eyebrow">Your journey</div><div class="latest-art">${wave(7)}</div><h3>${latest?e(latest.value.title):'Make room for your music'}</h3><p>${latest?`Your latest practice · ${date(latest.value.createdAt)}<br>Every recording is a little piece of progress.`:'Your first recording is the beginning of something good. No perfect takes needed.'}</p><button class="outline" ${latest?(latest.value.type==='practice-session'?'data-page="practice"':`data-open="${e(latest.url)}"`):'data-action="record"'}>${icon(latest?'play':'mic')}${latest?(latest.value.type==='practice-session'?'Open My Practice':'Revisit your latest'):'Save your first take'}</button></div><div class="side-card"><div class="section-head"><h3>Your people</h3><button class="text-btn" data-action="friends">View all ${icon('arrow-up-right')}</button></div>${friends().slice(0,3).map(a=>`<div class="friend-mini">${avatar(a)}<div><strong>${e(profile(a).name)}</strong><span>${e(profile(a).instrument||'Making music')}</span></div></div>`).join('')||'<p>A little encouragement goes a long way. Find your people.</p>'}<button class="text-btn" style="margin-top:20px" data-action="friends">${icon('user-round-plus')}Invite a friend</button></div><div class="side-card quote-card"><div class="quote">“Without music, life would be a mistake.”</div><div class="eyebrow">Friedrich Nietzsche</div></div><div class="footer-note">Made for the music you’re becoming.<br>ThisTake · Practice, in progress.</div></aside></div>`}
function empty(title,text,action,label){return `<div class="empty">${icon('music-2')}<h3>${e(title)}</h3><p>${e(text)}</p><button class="outline" data-action="${action}">${e(label)}</button></div>`}
function archiveWave(samples){const values=Array.isArray(samples)&&samples.length?samples.slice(0,120):[0,0,0,0,0,0,0,0],peak=Math.max(.001,...values.filter(Number.isFinite));return `<div class="waveform" aria-hidden="true">${values.map(level=>`<i style="height:${Math.max(2,Math.min(100,(Number.isFinite(level)?level:0)/peak*100))}%"></i>`).join('')}</div>`}
function postCard(o){const v=o.value,privatePost=v.type==='practice',own=o.actor===me(),n=profile(o.actor).name,archivePost=!!v.sessionId;return `<article class="post ${archivePost?'archive-shared-post':''}"><div class="post-head">${avatar(o.actor)}<div class="person"><strong>${e(n)}</strong><span>${e(profile(o.actor).instrument||v.instrument||'Musician')} <span style="display:inline">· ${date(v.createdAt)}</span></span></div><span class="tag">${icon(privatePost?'lock-keyhole':'users-round')}${privatePost?'Only you':'Friends'}</span></div><h3>${e(v.title)}</h3>${archivePost?'<div class="archive-media-row">':`<p>${e(v.caption)}</p>`}${v.mediaType?.startsWith('video/')?`<button class="outline" data-open="${e(o.url)}">${icon('video')}Watch recording · ${duration(v.duration)}</button>`:`<div class="player"><button class="play" data-play="${e(o.url)}" aria-label="Play ${e(v.title)}">${icon('play')}</button>${archivePost?archiveWave(v.clipWaveform):wave(v.createdAt%17)}<span class="duration">${duration(v.duration)}</span></div>`}${archivePost?`<div class="archive-time-column">${sessionTimeMarkup(sessionDurationFor(o,state.objects))}</div></div>`:''}${archivePost&&v.caption?`<p class="archive-post-note">${e(v.caption)}</p>`:""}${privatePost && own ? sessionPoints(o) : ''}${v.demoSample?'<div class="demo-label">Demo sound · generated melody, not a musician’s recording</div>':''}<div class="post-footer"><button data-open="${e(o.url)}">${icon(privatePost?'audio-lines':'message-circle')}${privatePost?'Open practice':`${commentsFor(o).length||''} ${commentsFor(o).length===1?'comment':'comments'} · Leave a little encouragement`}</button>${own?`${workspace?`<button data-feature-yudo="${e(o.url)}">Feature on Yudo</button>`:""}<button data-share="${e(o.url)}">${icon('share-2')}Share</button>`:likeButton(o)}</div></article>`}
function legacyLibrary(){const hasArchive=state.objects.some(o=>o.actor===me()&&o.value.type==='practice-session'),all=ownEntries(),entries=all.filter(o=>state.filter==='all'||(state.filter==='audio'?o.value.mediaType.startsWith('audio/'):o.value.mediaType.startsWith('video/')));return `<div class="heading"><div><h1>Your music, in progress</h1><p>A collection of little steps. Every take belongs here.</p></div><button class="outline" data-action="record">${icon('plus')}New practice</button></div><div class="section-head"><h2>${hasArchive?'Uploaded and video recordings':'Your recordings'} <span class="muted">(${all.length})</span></h2><div class="actions" style="margin:0">${['all','audio','video'].map(f=>`<button class="${state.filter===f?'outline':'text-btn'}" data-filter="${f}">${f[0].toUpperCase()+f.slice(1)}</button>`).join('')}</div></div>${state.loading?'<div class="loading">Opening your practice library…</div>':state.error?`<div class="error">${e(state.error)} <button data-action="refresh">Retry</button></div>`:entries.length?`<div class="library-grid">${entries.map(postCard).join('')}</div>`:hasArchive?'<div class="empty"><h3>No uploaded or video recordings in this view</h3><p>Your saved audio sessions are in the Audio archive above.</p></div>':empty(all.length?'No recordings in this format yet':'Your journey starts with one take','Save a verse, a few chords, or whatever you’re working on. It’s just for you until you choose to share.','record','Log your first practice')}`}
function library(){return archive.libraryMarkup() + legacyLibrary();}
function profilePage(p){return `<div class="heading"><div><h1>A little about you</h1><p>Your music. Your own way.</p></div></div><section class="points-total" aria-label="Practice points"><span>Practice points</span><strong>${state.loading ? '…' : pointsFormatter.format(points.total)}</strong></section><form id="profile-form" class="profile-form">${avatar(me())}<label for="p-name">Display name</label><input id="p-name" name="name" maxlength="60" value="${e(p.name)}" required><label for="p-instrument">Instrument or voice</label><input id="p-instrument" name="instrument" maxlength="80" placeholder="Guitar, piano, voice…" value="${e(p.instrument||'')}"><label for="p-interests">Musical interests</label><textarea id="p-interests" name="interests" maxlength="300" placeholder="What do you love to play?">${e(p.interests||'')}</textarea><label for="p-avatar">Avatar URL (optional)</label><input id="p-avatar" name="avatar" type="url" placeholder="https://…" value="${e(p.avatar||'')}"><p class="form-note">Your profile is visible to other ThisTake users. Recordings remain private until you share.</p><button class="primary" type="submit">Save profile ${icon('check')}</button><div id="profile-error" role="alert"></div><div class="actions"><button type="button" class="outline" data-action="copy-profile">${icon('link')}Copy profile link</button><button type="button" class="outline" data-action="logout">${icon('log-out')}Log out</button></div><h3 style="margin-top:30px">Blocked accounts</h3>${blocked().map(a=>`<div class="friend-row"><div class="person"><strong>${e(profile(a).name)}</strong></div><button type="button" class="text-btn" data-unblock="${e(a)}">Unblock</button></div>`).join('')||'<p class="form-note">No blocked accounts.</p>'}</form>`}
function renderLogin(){app.innerHTML=`<div class="login-layout"><section class="login-story"><span class="brand">${brand()}</span><h1>Small sessions.<br><em>Beautiful</em><br>beginnings.</h1><p>Play something, capture your progress, and share the journey with your people.</p><div class="eyebrow">Practice, in progress. Always.</div><div class="record-disc" aria-hidden="true"></div></section><section class="login-form"><div class="login-inner"><span class="eyebrow muted">Your own little practice room</span><h2 style="margin-top:16px">Come as you are.</h2><p>No perfect takes. No pressure to perform. Just a place for your music to grow.</p><button class="primary" data-action="login">Log in / Create account ${icon('arrow-right')}</button><div class="divider">or have a look around</div><button class="outline" data-action="demo">${icon('headphones')}Explore the demo</button><p class="small">Real accounts use Graffiti. You choose what to save and who gets to hear it.<br>Demo recordings stay in this browser.</p><div id="login-error" role="alert"></div></div></section></div>`;refreshIcons()}
async function refresh(quiet=false){if(!state.repo)return;const current=state.repo,generation=accountEpoch;if(!quiet){state.loading=true;render()}try{const rows=await current.list();if(generation!==accountEpoch||current!==state.repo)return;state.objects=await archive.refresh(rows);if(generation!==accountEpoch||current!==state.repo)return;state.error='';archive.retrySync().catch(()=>{})}catch(err){if(generation===accountEpoch&&current===state.repo){state.objects=await archive.refresh(state.objects);state.error=`We couldn’t load all your recordings. ${errorText(err)}`}}finally{if(generation===accountEpoch&&current===state.repo){state.loading=false;render()}}}
async function startSession(session,demo=false){archive.dispose();const generation=++accountEpoch;cleanupTake();closeModal();state.session=session;state.demo=demo;state.repo=new Repository(session,demo);state.objects=[];state.page='home';await refresh();if(generation!==accountEpoch)return;clearInterval(refreshTimer);refreshTimer=setInterval(()=>{if(!overlays.children.length&&state.repo&&!document.hidden&&!activePlayer)refresh(true)},45000);if(!state.error&&!state.objects.some(o=>o.actor===me()&&o.value.type==='profile'))onboard();else if(new URLSearchParams(location.search).get('friend'))openFriends();}
function showModal(title,body,{drawer=false,cleanup=null}={}){if(overlays.children.length)closeModal(false);else focusReturn=document.activeElement;modalCleanup=cleanup;overlays.innerHTML=`<div class="backdrop"><section class="modal ${drawer?'drawer':''}" role="dialog" aria-modal="true" aria-labelledby="dialog-title"><div class="modal-head"><h2 id="dialog-title">${e(title)}</h2><button class="icon-btn" data-action="close" aria-label="Close dialog">${icon('x')}</button></div>${body}</section></div>`;document.querySelector('.shell')?.setAttribute('inert','');document.querySelector('.login-layout')?.setAttribute('inert','');document.body.style.overflow='hidden';refreshIcons();overlays.querySelector('input:not([type=file]):not([type=hidden]),button,textarea')?.focus()}
function closeModal(restore=true){if(take?.saving)return;modalCleanup?.();modalCleanup=null;overlays.querySelectorAll('audio,video').forEach(el=>el.pause());overlays.innerHTML='';document.querySelector('.shell')?.removeAttribute('inert');document.querySelector('.login-layout')?.removeAttribute('inert');document.body.style.overflow='';if(restore){if(focusReturn?.isConnected&&focusReturn!==document.body&&!focusReturn.closest('[inert]'))focusReturn.focus();else (document.querySelector('.nav [aria-current=page]')||document.querySelector('[data-action=record]')||document.querySelector('[data-action=friends]'))?.focus()}}
document.addEventListener('keydown',ev=>{if(!overlays.children.length)return;if(ev.key==='Escape'){ev.preventDefault();closeModal()}if(ev.key==='Tab'){const els=[...overlays.querySelectorAll('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),summary,audio[controls],video[controls],[tabindex="0"]')].filter(el=>el.getClientRects().length);const first=els[0],last=els.at(-1);if(ev.shiftKey&&document.activeElement===first){ev.preventDefault();last?.focus()}else if(!ev.shiftKey&&document.activeElement===last){ev.preventDefault();first?.focus()}}});
function onboard(){showModal('Make yourself at home',`<p>A rough take is a great place to start. Add a name so your friends recognize you.</p><form id="onboard"><label for="on-name">Display name</label><input id="on-name" name="name" required maxlength="60" placeholder="What should we call you?"><label for="on-instrument">Instrument or voice (optional)</label><input id="on-instrument" name="instrument" maxlength="80" placeholder="What do you play?"><div class="actions"><button class="primary" type="submit">Make it yours ${icon('arrow-right')}</button><button type="button" class="text-btn" data-action="record">Skip for now</button></div><div class="inline-error" role="alert"></div></form>`)}
function commentsFor(o){return state.objects.filter(c=>c.value.type==='comment'&&c.value.post===o.url&&!blocked().includes(c.actor)&&!hidden().includes(c.url)&&(c.actor===o.actor||(o.value.audience||[]).includes(c.actor))).sort((a,b)=>a.value.createdAt-b.value.createdAt)}
async function getBlob(o){if(!mediaCache.has(o.value.media)){const b=await state.repo.media(o.value.media);if(!(b instanceof Blob))throw new Error('This recording is unavailable.');mediaCache.set(o.value.media,URL.createObjectURL(b))}return mediaCache.get(o.value.media)}
async function play(o,button){if(activePlayer?.url===o.url){activePlayer.audio.pause();button.innerHTML=icon('play');button.closest('.player')?.classList.remove('playing');activePlayer=null;refreshIcons();return}stopPlayback();button.disabled=true;try{const url=await getBlob(o),audio=new Audio(url);activePlayer={audio,url:o.url,button};audio.onended=()=>stopPlayback();audio.onerror=()=>{stopPlayback();toast('This recording could not be played. Try another format.')};await audio.play();button.innerHTML=icon('pause');button.setAttribute('aria-label','Pause recording');button.closest('.player')?.classList.add('playing');refreshIcons()}catch(err){stopPlayback();toast(errorText(err))}finally{button.disabled=false}}
function stopPlayback(){if(activePlayer){activePlayer.audio.pause();activePlayer.button.innerHTML=icon('play');activePlayer.button.setAttribute('aria-label','Play recording');activePlayer.button.closest('.player')?.classList.remove('playing');activePlayer=null;refreshIcons()}}
async function openPost(o){stopPlayback();const own=o.actor===me(),privateEntry=o.value.type==='practice',archivePost=!!o.value.sessionId;showModal(privateEntry?'Your practice':'A moment of music',` ${archivePost?`<div class="archive-preview-person">${avatar(o.actor)}<div><strong>${e(profile(o.actor).name)}</strong><span>${o.value.type==='public'?'Public link':'Friends'}</span></div></div>`:""}<h3>${e(o.value.title)}</h3>${archivePost?`<div class="archive-media-row"><div class="archive-post-wave">${archiveWave(o.value.clipWaveform)}</div><div class="archive-time-column">${sessionTimeMarkup(sessionDurationFor(o,state.objects))}</div></div>`:`<p style="margin-top:10px">${e(o.value.caption)}</p>`}<div id="detail-player" class="loading">Opening recording…</div>${archivePost&&o.value.caption?`<p class="archive-post-note">${e(o.value.caption)}</p>`:""}${privateEntry && own ? sessionPoints(o) : ''}<div class="privacy-note">${icon(privateEntry?'lock-keyhole':'users-round')}${privateEntry?'Only you can access this recording until you choose to share.':'Shared with friends selected when this was posted.'}</div>${own?`<div class="actions"><button class="outline" data-share="${e(o.url)}">${icon('share-2')}Sharing options</button><button class="text-btn" data-delete="${e(o.url)}">${icon('trash-2')}Delete ${privateEntry?'practice':'shared version'}</button></div>`:`<div class="actions"><span data-post-reaction>${likeButton(o)}</span><button class="text-btn" data-hide="${e(o.url)}">Hide post</button><button class="text-btn" data-block="${e(o.actor)}">Block account</button></div>`}${!privateEntry?`<h3 style="margin:25px 0 8px">A little encouragement</h3><div id="comments">${commentMarkup(o)}</div><form id="comment-form" data-post="${e(o.url)}"><label for="comment-text">What did you notice or enjoy?</label><textarea id="comment-text" name="text" maxlength="1000" required placeholder="Leave a kind word…"></textarea><button type="submit" class="primary">Post comment ${icon('arrow-up-right')}</button><div class="inline-error" role="alert"></div></form>`:''}`);
 try{const url=await getBlob(o);const holder=document.querySelector('#detail-player');if(!holder)return;holder.className='';holder.innerHTML=`<${o.value.mediaType.startsWith('video/')?'video':'audio'} controls src="${url}" aria-label="${e(o.value.title)}"></${o.value.mediaType.startsWith('video/')?'video':'audio'}>`}catch(err){const h=document.querySelector('#detail-player');if(h){h.className='error';h.textContent=errorText(err)}}}
function commentMarkup(o){return commentsFor(o).map(c=>`<div class="comment"><div class="comment-head">${avatar(c.actor)}<strong>${e(profile(c.actor).name)}</strong><button class="text-btn" ${c.actor===me()?`data-delete-comment="${e(c.url)}"`:`data-hide-comment="${e(c.url)}"`}>${c.actor===me()?'Delete':'Hide'}</button></div><p>${e(c.value.text)}</p></div>`).join('')||'<p class="form-note">Be the first to leave a little encouragement.</p>'}
function openFriends(){const fs=friends(),requests=pendingRequests(state.objects,me(),blocked());const incoming=requests.filter(o=>o.value.target===me()),outgoing=requests.filter(o=>o.actor===me());showModal('Your people',`<p>Small wins sound even better with friends.</p><form id="find-friend"><label for="friend-handle">Find a friend by exact handle</label><div class="search-row"><input id="friend-handle" name="handle" required placeholder="Their Graffiti handle" value="${e(new URLSearchParams(location.search).get('friend')||'')}"><button class="primary" type="submit" aria-label="Find friend">${icon('search')}</button></div><div class="inline-error" role="alert"></div></form><div id="friend-result"></div><button class="text-btn" data-action="copy-profile" style="margin-top:18px">${icon('link')}Copy your profile link</button>${incoming.length?`<h3>Incoming requests <span class="muted">(${incoming.length})</span></h3>${incoming.map(o=>`<div class="friend-row">${avatar(o.actor)}<div class="person"><strong>${e(profile(o.actor).name)}</strong></div><button class="outline" data-accept="${e(o.url)}">Accept</button><button class="text-btn" data-decline="${e(o.url)}">Decline</button></div>`).join('')}`:''}<h3>Friends <span class="muted">(${fs.length})</span></h3>${fs.map(a=>`<div class="friend-row">${avatar(a)}<div class="person"><strong>${e(profile(a).name)}</strong><span>${e(profile(a).instrument||'Musician')}</span></div><button class="text-btn" data-unfriend="${e(a)}">Remove</button></div>`).join('')||'<p class="form-note">Invite someone to share the journey.</p>'}${outgoing.length?`<h3>Sent requests</h3>${outgoing.map(o=>`<div class="friend-row"><div class="person"><strong>${e(profile(o.value.target).name)}</strong><span>Waiting to connect</span></div><button class="text-btn" data-cancel="${e(o.url)}">Cancel</button></div>`).join('')}`:''}<div class="privacy-note">${icon('lock-keyhole')}New friends won’t automatically see earlier posts. Removing a friend doesn’t retract access to previously shared recordings.</div>`,{drawer:true})}
let take=null;
function cleanupTake(){if(!take)return;take.cancelled=true;if(take.timer)clearInterval(take.timer);if(take.recorder?.state==='recording')take.recorder.stop();take.stream?.getTracks().forEach(t=>t.stop());take.audioContext?.close().catch(()=>{});if(take.preview)URL.revokeObjectURL(take.preview);take=null}
function openRecorder(){stopPlayback();showModal('A little practice goes a long way',`<span class="step-label">01 / CHOOSE YOUR FORMAT</span><p style="margin-top:15px">A verse, a few chords, something new. No perfect takes needed.</p><div class="mode-grid"><button class="mode" data-capture="audio">${icon('mic')}Audio</button><button class="mode" data-capture="video">${icon('video')}Video</button><button class="mode" data-action="upload">${icon('upload')}Upload</button></div><input type="file" id="take-file" accept="audio/*,video/*" hidden><div id="take-stage"></div><div class="privacy-note">${icon('lock-keyhole')}Private by default. Share only when you feel ready.</div><p class="form-note">New audio sessions up to one hour · Video and uploads up to 5 minutes / 100 MB</p>`,{cleanup:cleanupTake});take={blob:null,preview:null,duration:0,cancelled:false,operationId:crypto.randomUUID()};}
function takeError(err){const stage=document.querySelector('#take-stage');if(stage){const el=document.createElement('div');el.className='error';el.setAttribute('role','alert');el.textContent=errorText(err);stage.append(el)}}
async function startCapture(kind){if(kind==='audio'){await archive.start();return}if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder){takeError(new Error('Browser recording is unavailable here. Upload a recording instead, or use a secure browser with camera and microphone access.'));return}document.querySelectorAll('[data-capture]').forEach(b=>b.disabled=true);const current=take;try{const stream=await navigator.mediaDevices.getUserMedia({audio:true,video:kind==='video'});if(current!==take||current.cancelled){stream.getTracks().forEach(t=>t.stop());return}take.stream=stream;const types=kind==='video'?['video/webm;codecs=vp8,opus','video/mp4','video/webm']:['audio/webm;codecs=opus','audio/mp4','audio/webm'];const mime=types.find(t=>MediaRecorder.isTypeSupported(t));const recorder=new MediaRecorder(stream,mime?{mimeType:mime}:{});take.recorder=recorder;const chunks=[];recorder.ondataavailable=ev=>{if(ev.data.size)chunks.push(ev.data)};recorder.onerror=()=>{stream.getTracks().forEach(t=>t.stop());takeError(new Error('Recording was interrupted. Please try again.'))};const started=Date.now();const activityLevels=[];recorder.onstop=()=>{stream.getTracks().forEach(t=>t.stop());clearInterval(current.timer);if(current.cancelled||current!==take)return;current.audioContext?.close().catch(()=>{});current.blob=new Blob(chunks,{type:recorder.mimeType});current.duration=Math.min((Date.now()-started)/1000,MAX_SECONDS);current.activity=activityLevels.length ? Promise.resolve(audibleSeconds(activityLevels,current.duration)) : estimateUploadActivity(current.blob);showPreview()};document.querySelector('#take-stage').innerHTML=`<div class="record-zone">${kind==='video'?'<video id="live-camera" autoplay muted playsinline aria-label="Camera preview"></video>':''}<div class="timer"><span class="recording-dot"></span> <span id="record-time">0:00</span></div><div class="input-meter" role="meter" aria-label="Microphone input level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span id="input-level" style="width:0"></span></div><p class="form-note">Microphone active · Make a little music.</p><button class="outline" data-action="stop-recording">${icon('square')}Finish recording</button></div>`;if(kind==='video')document.querySelector('#live-camera').srcObject=stream;let analyser,levels;try{current.audioContext=new AudioContext();analyser=current.audioContext.createAnalyser();analyser.fftSize=2048;current.audioContext.createMediaStreamSource(stream).connect(analyser);levels=new Float32Array(analyser.fftSize)}catch{}recorder.start(250);take.timer=setInterval(()=>{if(analyser){analyser.getFloatTimeDomainData(levels);const signal = rms(levels);if (current.audioContext.state === 'running') activityLevels.push(signal);const level=Math.min(100,signal*200);const meter=document.querySelector('#input-level');if(meter){meter.style.width=`${level}%`;meter.parentElement.setAttribute('aria-valuenow',Math.round(level))}}const elapsed=(Date.now()-started)/1000;const el=document.querySelector('#record-time');if(el)el.textContent=duration(elapsed);if(elapsed>=MAX_SECONDS&&recorder.state==='recording')recorder.stop()},200);refreshIcons()}catch(err){takeError(new Error(err.name==='NotAllowedError'?'Microphone or camera access was declined. Enable it in your browser, or upload a recording instead.':errorText(err)));document.querySelectorAll('[data-capture]').forEach(b=>b.disabled=false)}}
async function acceptFile(file){if(!file)return;const current=take;const url=URL.createObjectURL(file);const el=document.createElement(file.type.startsWith('video/')?'video':'audio');el.preload='metadata';el.src=url;document.querySelector('#take-stage').innerHTML='<div class="loading">Checking your recording…</div>';let timer;try{await new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(new Error('Could not read this recording. Try another format.')),10000);el.onloadedmetadata=()=>{if(Number.isFinite(el.duration))resolve();else{el.currentTime=1e10;el.ontimeupdate=()=>resolve()}};el.onerror=()=>reject(new Error('This browser could not play that file. Try another format.'))});validateMedia(file,el.duration);if(take!==current)return;current.blob=file;current.duration=el.duration;current.activity=estimateUploadActivity(file);showPreview()}catch(err){takeError(err)}finally{clearTimeout(timer);el.removeAttribute('src');el.load();URL.revokeObjectURL(url)}}
function showPreview(){try{validateMedia(take.blob,take.duration)}catch(err){takeError(err);return}take.stream?.getTracks().forEach(t=>t.stop());take.audioContext?.close().catch(()=>{});if(take.preview)URL.revokeObjectURL(take.preview);take.preview=URL.createObjectURL(take.blob);const tag=take.blob.type.startsWith('video/')?'video':'audio';document.querySelector('.mode-grid').hidden=true;document.querySelector('.step-label').textContent='02 / MAKE IT YOURS';document.querySelector('#take-stage').innerHTML=`<${tag} controls src="${take.preview}" aria-label="Your recording preview"></${tag}><form id="save-take"><label for="take-title">What are you working on? <span class="muted">(optional)</span></label><input id="take-title" name="title" maxlength="120" placeholder="A song, a small breakthrough…"><label for="take-caption">A note for this take <span class="muted">(optional)</span></label><textarea id="take-caption" name="caption" maxlength="2000" placeholder="How did it feel? What would you like to remember?"></textarea><div class="actions"><button class="primary" type="submit">${icon('lock-keyhole')}Save privately</button><button class="text-btn" type="button" data-action="record">Re-record / replace</button></div><div class="inline-error" role="alert"></div><div id="save-progress" role="status"></div></form>`;refreshIcons();document.querySelector('#take-title').focus()}
async function saveTake(form) {
  const current = take;
  const repo = state.repo;
  const epoch = accountEpoch;
  const button = form.querySelector('[type=submit]');
  const replaceButton = form.querySelector('[data-action=record]');
  const progress = form.querySelector('#save-progress');
  const fields = new FormData(form);
  const isCurrent = () => epoch === accountEpoch && current === take && !current.cancelled;
  current.saving = true;
  button.disabled = true;
  replaceButton.disabled = true;
  progress.innerHTML = '<div class="progress-track"><span></span></div>Saving your private recording…';
  try {
    validateMedia(current.blob, current.duration);
    const activity = await current.activity;
    if (!isCurrent()) return;
    if (!current.media) current.media = await repo.upload(current.blob);
    if (!isCurrent()) return;
    const value = {
      title: String(fields.get('title')).trim() || `Practice — ${date(Date.now())}`,
      caption: String(fields.get('caption')).trim(),
      media: current.media,
      mediaType: current.blob.type,
      duration: current.duration,
      operationId: current.operationId,
      ...(Number.isFinite(activity) ? { audioActivitySeconds: Math.min(activity, current.duration) } : {}),
    };
    const rows = await repo.list();
    if (!isCurrent()) return;
    const existing = rows.find(row => row.actor === repo.actor && row.value.type === 'practice' &&
      row.value.operationId === current.operationId);
    const saved = existing || await repo.post('practice', value);
    if (!isCurrent()) return;
    state.objects = existing ? rows : [...rows, saved];
    current.saving = false;
    closeModal();
    render();
    showModal('A moment worth keeping', `
      <div class="success-body"><div class="success-symbol">${icon('check')}</div>
        <h2>Practice saved.</h2><p>This recording is just for you.</p>${sessionPoints(saved)}
      </div>
      <div class="actions practice-saved-actions">
        <button class="primary" data-share="${e(saved.url)}">${icon('users-round')}Share with friends</button>
        <button class="outline" data-open="${e(saved.url)}">${icon('play')}Play recording</button>
        <button class="text-btn" data-action="close">Done</button>
      </div>`);
  } catch (error) {
    if (!isCurrent()) return;
    form.querySelector('.inline-error').innerHTML =
      `<div class="error">${e(errorText(error))} Your take is still here. Try saving again.</div>`;
    button.disabled = false;
    replaceButton.disabled = false;
    progress.textContent = '';
  } finally {
    current.saving = false;
  }
}
function openSharing(o){if(o.actor!==me())return;const source=sharingSource(o,state.objects);if(!source){toast('Open sharing from the original entry in My Practice.');return}const versions=sharingVersions(source,state.objects,me());showModal('Share a little of your journey',`<p>Your original recording stays private. Each share creates a separate copy with the audience you choose.</p><h3>${e(source.value.title)}</h3><div class="privacy-note">${icon('users-round')}Share with your ${friends().length} current friends. New friends won’t automatically see this post.</div><button class="primary" data-publish-friends="${e(source.url)}" ${!friends().length||versions.some(v=>v.value.type==='shared')?'disabled':''}>${icon('users-round')}${versions.some(v=>v.value.type==='shared')?'Already shared with friends':'Share with friends'}</button>${!friends().length?'<p class="form-note">Add a friend from Home to share with your people.</p>':''}<h3 style="margin-top:28px">A link you can send anywhere</h3><p class="form-note">Anyone with this link can view this recording. The link can be forwarded. Public links exclude private history and friends-only comments.</p><button class="outline" data-publish-public="${e(source.url)}">${icon('link')}Create public link</button><div class="inline-error" role="alert"></div><div id="share-progress" role="status"></div>${versions.length?`<h3 style="margin-top:28px">Existing shares</h3>${versions.map(v=>`<div class="friend-row"><div class="person"><strong>${v.value.type==='public'?'Public link':'Friends post'}</strong><span>${date(v.value.createdAt)}</span></div>${v.value.type==='public'?`<button class="text-btn" data-copy-public="${e(v.url)}">Copy link</button>`:''}<button class="text-btn" data-remove-share="${e(v.url)}">Remove</button></div>`).join('')}`:''}<p class="form-note">Removing a share can’t retract copies someone has already downloaded.</p>`)}
const publishing=new Map();
async function publish(source,isPublic,button){if(state.demo&&isPublic){toast('Public links need a real Graffiti account. Demo recordings stay in this browser.');return}button.disabled=true;const key=`${source.url}:${isPublic?'public':'shared'}`;let operation=publishing.get(key);if(!operation){operation={id:shareOperationId(source,isPublic,crypto.randomUUID())};publishing.set(key,operation)}try{document.querySelector('#share-progress').textContent='Creating a separately shared copy…';const existing=sharingVersions(source,state.objects,me()).find(o=>o.value.type===(isPublic?'public':'shared'));if(existing){if(isPublic)await copy(linkTo('post',existing.url));else toast('Already shared with friends.');return}const audience=isPublic?null:[me(),...friends()];if(!isPublic&&audience.length<2)throw new Error('Add a friend before sharing.');if(!operation.media){const blob=await state.repo.media(source.value.media);operation.media=await state.repo.upload(blob,audience)}const p=ownProfile();const value={...sharedCopyValue(source,operation.media,p,operation.id),...(!isPublic?{audience}: {})};const rows=await state.repo.list();const result=rows.find(r=>r.actor===me()&&r.value.operationId===operation.id)||await state.repo.post(isPublic?'public':'shared',value,audience);state.objects.push(result);render();openSharing(source);if(isPublic)await copy(linkTo('post',result.url));else toast('Shared with your people. A little better, together.')}catch(err){const holder=overlays.querySelector('.inline-error');if(holder)holder.innerHTML=`<div class="error">${e(errorText(err))} Your private recording is safe.</div>`;button.disabled=false}finally{const p=document.querySelector('#share-progress');if(p)p.textContent=''}}
async function updateSettings(patch){const value={...settings(),...patch};const next=await state.repo.post('settings',value);state.objects.push(next);render()}
async function removeShared(o) {
  const repo = state.repo;
  const epoch = accountEpoch;
  try { await repo.removeMedia(o.value.media); }
  catch (error) { if (!/NotFound/.test(error.name)) throw error; }
  if (epoch !== accountEpoch) return;
  await repo.remove(o.url);
  if (epoch !== accountEpoch) return;
  state.objects = state.objects.filter(row => row.url !== o.url);
  render();
}
function excerptCleanup() {
  if (state.demo || !state.session) return null;
  if (workspace) return workspace.crosspost();
  const epoch = accountEpoch;
  return new CrosspostService(graffiti, state.session, { isCurrent: () => accountEpoch === epoch });
}
async function deleteRecording(o) {
  const repo = state.repo;
  const epoch = accountEpoch;
  if (o.actor !== me()) throw new Error('Only the author can delete this recording.');
  if (o.value.type === 'practice') {
    await excerptCleanup()?.removeForSource(o.url);
    if (epoch !== accountEpoch) return;
    for (const share of state.objects.filter(row => row.actor === repo.actor &&
      row.value.source === o.url && ['shared', 'public'].includes(row.value.type))) {
      if (epoch !== accountEpoch) return;
      await removeShared(share);
    }
  }
  if (epoch !== accountEpoch) return;
  await removeShared(o);
  if (epoch !== accountEpoch) return;
  closeModal();
  render();
  toast('Recording deleted');
}
async function confirmDeletion(o){showModal('Delete this recording?',`<p>${o.value.type==='practice'?'This deletes the private recording, its shared versions, and any derived public clips featured on Yudo.':'This removes the shared version.'} Downloaded copies cannot be retracted.</p><div class="actions"><button class="primary" data-confirm-delete="${e(o.url)}">Delete recording</button><button class="outline" data-action="close">Keep it</button></div><div class="inline-error" role="alert"></div>`)}
async function publicPage(url){app.innerHTML=`<main class="public-page"><span class="brand">${brand()}</span><div class="loading">Opening a moment of music…</div></main>`;refreshIcons();try{const o=await readPublic(url);if(!['public','excerpt'].includes(o.value.type)||o.allowed!=null)throw new Error('This public recording is unavailable.');app.innerHTML=`<main class="public-page"><a class="brand" href="${location.pathname}">${brand()}</a><div class="eyebrow muted">A little music, shared with you</div>${o.value.sessionId?"":`<h1>${e(o.value.title)}</h1>`}<article class="post ${o.value.sessionId?'archive-shared-post':''}"><div class="person"><strong>${e(o.value.displayName)}</strong><span>${e(o.value.instrument||'Musician')} · ${date(o.value.createdAt)}</span></div>${o.value.sessionId?`<h1>${e(o.value.title)}</h1>`:""}${o.value.sessionId?`<div class="archive-media-row"><div class="archive-post-wave">${archiveWave(o.value.clipWaveform)}</div><div class="archive-time-column">${sessionTimeMarkup(sessionDurationFor(o))}</div></div>`:`<p style="margin:20px 0">${e(o.value.caption)}</p>`}<div id="public-player" class="loading">Opening recording…</div>${o.value.sessionId&&o.value.caption?`<p class="archive-post-note">${e(o.value.caption)}</p>`:""}</article><p class="form-note">Play something, capture your progress, share the journey.</p><a class="outline" href="${location.pathname}">Find your practice room ${icon('arrow-up-right')}</a></main>`;refreshIcons();const blob=await readPublicMedia(o.value.media),src=URL.createObjectURL(blob);document.querySelector('#public-player').innerHTML=`<${o.value.mediaType.startsWith('video/')?'video':'audio'} controls src="${src}" style="width:100%" aria-label="${e(o.value.title)}"></${o.value.mediaType.startsWith('video/')?'video':'audio'}>`}catch{app.innerHTML=`<main class="public-page"><span class="brand">${brand()}</span>${empty('This recording isn’t available','The owner may have removed this share, or the connection was interrupted.','public-retry','Try again')}<a class="text-btn" style="margin-top:20px" href="${location.pathname}">Go to ThisTake</a></main>`;refreshIcons()}}
async function toggleLike(post, button) {
  const repo = state.repo;
  const epoch = accountEpoch;
  const reaction = button.closest('[data-post-reaction]');
  if (!canLike(post, repo.actor) || blocked().includes(post.actor)) {
    throw new Error('This friends’ post is unavailable.');
  }

  button.disabled = true;
  const rows = await repo.list();
  if (epoch !== accountEpoch) return;
  const currentPost = rows.find(row => row.url === post.url);
  if (!canLike(currentPost, repo.actor)) throw new Error('This friends’ post is unavailable.');
  const existing = rows.filter(row => row.actor === repo.actor && row.value.type === 'like' &&
    row.value.post === post.url);
  if (button.getAttribute('aria-pressed') === 'true') {
    for (const like of existing) {
      if (epoch !== accountEpoch) return;
      try { await repo.remove(like.url); }
      catch (error) { if (!/NotFound/.test(error.name)) throw error; }
    }
  } else if (!existing.some(row => row.value.createdAt >= currentPost.value.createdAt)) {
    rows.push(await repo.post('like', { post: post.url }, [repo.actor, post.actor]));
  }
  if (epoch !== accountEpoch) return;
  state.objects = button.getAttribute('aria-pressed') === 'true'
    ? rows.filter(row => !existing.includes(row)) : rows;
  render();
  if (reaction?.isConnected) {
    reaction.innerHTML = likeButton(currentPost);
    refreshIcons();
    reaction.querySelector('button')?.focus();
  } else if (!overlays.children.length) {
    app.querySelector(`[data-like-post="${CSS.escape(post.url)}"]`)?.focus();
  }
}

document.addEventListener('click',async ev=>{const b=ev.target.closest('button');if(!b||b.disabled)return;const d=b.dataset;const find=url=>state.objects.find(o=>o.url===url);try{
  if(d.likePost){await toggleLike(find(d.likePost),b);return}
  if(d.featureYudo){await workspace.feature(d.featureYudo);return}
  if(d.action==='record'&&state.loading){toast('Your practice room is still loading. Try again in a moment.');return}
  if(d.page){stopPlayback();state.page=d.page;state.error='';render();window.scrollTo(0,0);return}
  if(d.filter){state.filter=d.filter;render();return}
  if(d.play){await play(find(d.play),b);return}
  if(d.open){await openPost(find(d.open));return}
  if(d.share){openSharing(find(d.share));return}
  if(d.capture){await startCapture(d.capture);return}
  if(d.publishFriends){await publish(find(d.publishFriends),false,b);return}
  if(d.publishPublic){await publish(find(d.publishPublic),true,b);return}
  if(d.copyPublic){await copy(linkTo('post',d.copyPublic));return}
  if(d.removeShare){b.disabled=true;const o=find(d.removeShare),source=find(o.value.source);await removeShared(o);openSharing(source);toast('Shared version removed');return}
  if(d.delete){await confirmDeletion(find(d.delete));return}
  if(d.confirmDelete){b.disabled=true;await deleteRecording(find(d.confirmDelete));return}
  if(d.accept){b.disabled=true;const r=find(d.accept);await state.repo.post('accept',{request:r.url},[me(),r.actor]);await refresh(true);openFriends();toast('You’re connected. Make a little music together.');return}
  if(d.decline){b.disabled=true;const r=find(d.decline);await state.repo.post('decline',{request:r.url},[me(),r.actor]);await refresh(true);openFriends();return}
  if(d.cancel){b.disabled=true;await state.repo.remove(d.cancel);await refresh(true);openFriends();return}
  if(d.unfriend){b.disabled=true;await state.repo.post('unfriend',{target:d.unfriend},[me(),d.unfriend]);await refresh(true);openFriends();toast('Friend removed. Earlier shared posts keep their original audience.');return}
  if(d.request){b.disabled=true;const target=d.request;if(target===me()||friends().includes(target)||pendingRequests(state.objects,me(),blocked()).some(o=>o.actor===me()&&o.value.target===target))throw new Error('You’re already connected or a request is pending.');await state.repo.post('request',{target},[me(),target]);await refresh(true);openFriends();toast('Friend request sent');return}
  if(d.block){await updateSettings({blocked:[...new Set([...blocked(),d.block])]});closeModal();render();toast('Account blocked in ThisTake');return}
  if(d.unblock){await updateSettings({blocked:blocked().filter(a=>a!==d.unblock)});toast('Account unblocked');return}
  if(d.hide){await updateSettings({hidden:[...hidden(),d.hide]});closeModal();render();toast('Post hidden');return}
  if(d.hideComment){await updateSettings({hidden:[...hidden(),d.hideComment]});const o=find(overlays.querySelector('#comment-form').dataset.post);document.querySelector('#comments').innerHTML=commentMarkup(o);refreshIcons();return}
  if(d.deleteComment){b.disabled=true;await state.repo.remove(d.deleteComment);state.objects=state.objects.filter(o=>o.url!==d.deleteComment);const o=find(overlays.querySelector('#comment-form').dataset.post);document.querySelector('#comments').innerHTML=commentMarkup(o);render();refreshIcons();return}
  switch(d.action){
    case 'login': await graffiti.login();break;
    case 'demo': b.disabled=true;await seedDemo();await startSession({actor:'demo:you'},true);sessionStorage.setItem('encore-demo','yes');break;
    case 'logout':if(!state.demo){await graffiti.logout(state.session)}else{sessionStorage.removeItem('encore-demo');endSession()}break;
    case 'record':openRecorder();break;
    case 'friends':openFriends();break;
    case 'refresh':await refresh();break;
    case 'close':closeModal();break;
    case 'copy-profile':await copy(linkTo('friend',state.demo?me():await graffiti.actorToHandle(me()).catch(()=>me())));break;
    case 'upload':document.querySelector('#take-file').click();break;
    case 'stop-recording':if(take?.recorder?.state==='recording'){b.disabled=true;take.recorder.stop()}break;
    case 'public-retry':await publicPage(publicUrl);break;
  }
}catch(err){const holder=overlays.querySelector('.inline-error')||document.querySelector('#login-error');if(holder)holder.innerHTML=`<div class="error">${e(errorText(err))}</div>`;else toast(errorText(err));b.disabled=false}});
document.addEventListener('change',ev=>{if(ev.target.id==='take-file')acceptFile(ev.target.files[0])});
document.addEventListener('submit',async ev=>{const form=ev.target;if(!['profile-form','onboard','find-friend','save-take','comment-form'].includes(form.id))return;ev.preventDefault();const button=form.querySelector('[type=submit]');if(button?.disabled)return;const fd=new FormData(form);if(form.id==='save-take'){await saveTake(form);return}button.disabled=true;try{
  if(form.id==='profile-form'||form.id==='onboard'){const name=String(fd.get('name')).trim();if(!name)throw new Error('Add a display name.');const avatar=String(fd.get('avatar')||'').trim();if(avatar&&!avatar.startsWith('https://'))throw new Error('Use an HTTPS address for your avatar.');const current=state.repo;const saved=await current.post('profile',{name,instrument:String(fd.get('instrument')||'').trim(),interests:String(fd.get('interests')||'').trim(),avatar},null);if(current!==state.repo)return;state.objects=[...state.objects.filter(o=>o.url!==saved.url),saved];await refresh(true);if(form.id==='onboard'){closeModal();showModal('Your room is ready',`<p>Save something just for you, or find a friend to share the journey.</p><div class="actions"><button class="primary" data-action="record">Record my first practice</button><button class="outline" data-action="friends">Find a friend</button></div>`)}else toast('Profile saved')}
  if(form.id==='find-friend'){const handle=String(fd.get('handle')).trim();let actor;if(state.demo){actor=state.objects.find(o=>o.value.type==='profile'&&(o.actor===handle||o.value.name.toLowerCase()===handle.toLowerCase()))?.actor;if(!actor)throw new Error('Demo lookup supports Maya Chen, Leo Rivera, and Nia Brooks. Real handles need a Graffiti account.')}else actor=await graffiti.handleToActor(handle);if(actor===me())throw new Error('That’s you! Share your profile link with a friend.');if(blocked().includes(actor))throw new Error('Unblock this account in Profile before connecting.');const p=profile(actor);document.querySelector('#friend-result').innerHTML=`<div class="friend-row">${avatar(actor)}<div class="person"><strong>${e(p.name==='A fellow musician'?handle:p.name)}</strong><span>${friends().includes(actor)?'Already friends':'Ready to connect'}</span></div>${!friends().includes(actor)?`<button class="outline" data-request="${e(actor)}">Add friend</button>`:''}</div>`;refreshIcons()}
  if(form.id==='comment-form'){const post=state.objects.find(o=>o.url===form.dataset.post),text=String(fd.get('text')).trim();if(!text||text.length>1000)throw new Error('Write a comment between 1 and 1,000 characters.');if(post.actor!==me()&&!(post.value.audience||[]).includes(me()))throw new Error('Only the original audience can comment.');form.dataset.operation||=crypto.randomUUID();const rows=await state.repo.list();let result=rows.find(o=>o.actor===me()&&o.value.operationId===form.dataset.operation);if(!result)result=await state.repo.post('comment',{post:post.url,text,operationId:form.dataset.operation},[...new Set([post.actor,...post.value.audience||[]])]);if(!state.objects.some(o=>o.url===result.url))state.objects.push(result);form.reset();delete form.dataset.operation;document.querySelector('#comments').innerHTML=commentMarkup(post);render();refreshIcons();document.querySelector('#comment-text')?.focus();toast('A little encouragement, sent')}
}catch(err){const holder=form.querySelector('.inline-error')||document.querySelector('#profile-error');if(holder)holder.innerHTML=`<div class="error">${e(errorText(err))}</div>`;else toast(errorText(err))}finally{button.disabled=false}});
function endSession(){accountEpoch++;archive.dispose();cleanupTake();closeModal();stopPlayback();clearInterval(refreshTimer);for(const url of mediaCache.values())URL.revokeObjectURL(url);mediaCache.clear();state.session=null;state.repo=null;state.objects=[];state.demo=false;render()}
graffiti.sessionEvents.addEventListener('login',ev=>{if(ev.detail.error){toast(`Sign-in interrupted. ${errorText(ev.detail.error)}`);return}if(new URLSearchParams(location.search).has('post')||new URLSearchParams(location.search).has('excerpt'))return;sessionStorage.removeItem('encore-demo');startSession(ev.detail.session)});
graffiti.sessionEvents.addEventListener('logout',ev=>{if(ev.detail.error){toast(errorText(ev.detail.error));return}if(ev.detail.actor===me())endSession()});
document.addEventListener('play',ev=>{if(ev.target.matches('audio,video')){stopPlayback();document.querySelectorAll('audio,video').forEach(el=>{if(el!==ev.target)el.pause()})}},true);
window.addEventListener('beforeunload',ev=>{if(take?.blob||take?.recorder?.state==='recording'){ev.preventDefault();ev.returnValue=''}});
if (standalone) {
  document.querySelector('#sylt-research').hidden = false;
  const supported = /(?:Windows NT|Macintosh)/.test(navigator.userAgent) &&
    /(?:Chrome|Firefox)\//.test(navigator.userAgent) &&
    !/(?:Edg|OPR)\//.test(navigator.userAgent) &&
    !/Mobile/.test(navigator.userAgent);
  document.querySelector('#sylt-browser-notice').hidden = supported;
}
const publicUrl=new URLSearchParams(location.search).get('post')||new URLSearchParams(location.search).get('excerpt');if(publicUrl)publicPage(publicUrl);else if(new URLSearchParams(location.search).get('demo')==='1'){seedDemo().then(()=>{sessionStorage.setItem('encore-demo','yes');startSession({actor:'demo:you'},true)})}else if(sessionStorage.getItem('encore-demo'))startSession({actor:'demo:you'},true);else render();

window.gtAppLifecycle={activate(){if(state.session)refresh()},beforeLeave(){if(archive.busy)return false;if(archive.recorder){if(!window.confirm('Finish recording before switching apps?'))return false;archive.recorder.finish();}if(take?.saving)return false;if(take?.recorder?.state==='recording'){if(!window.confirm('Stop the current ThisTake recording before switching apps?'))return false;take.recorder.stop();}return true},deactivate(){stopPlayback();document.querySelectorAll('audio,video').forEach(x=>x.pause())},dispose(){archive.dispose();endSession();graffiti.dispose?.()}};
