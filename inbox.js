(() => {
  const host = document.createElement('div');
  host.style.cssText='position:fixed;left:16px;top:96px;z-index:2147483647;display:none';
  document.documentElement.append(host);
  const ui=host.attachShadow({mode:'closed'});
  ui.innerHTML=`<style>:host{color-scheme:light}section{width:300px;padding:16px;background:#f7fbfa;color:#193a35;border:1px solid #9db8b1;border-radius:12px;box-shadow:0 6px 28px #0003;font:14px/1.5 system-ui}header{display:flex;align-items:center;justify-content:space-between;cursor:move;user-select:none;touch-action:none}b{font-size:18px}button,select{margin:3px;padding:5px 9px;cursor:pointer}button{border:1px solid #91ada5;background:white;color:#184f45;border-radius:5px}textarea{width:100%;box-sizing:border-box;margin:7px 0}output{display:block;overflow-wrap:anywhere;margin:8px 0}small{display:block}input{width:100%}</style><section><header><b>私信助手</b><button id="settings">模型设置</button></header><output id="status">打开一个私信会话，然后绑定。</output><button id="bind">绑定当前会话</button><select id="mode"><option value="off">暂停</option><option value="draft">生成草稿</option><option value="auto">自动回复</option></select><small id="media"></small><textarea id="draft" rows="3" placeholder="回复草稿"></textarea><button id="retry">处理最近来信</button><button id="send">发送草稿</button><details><summary>为最近来信补充原图或视频</summary><input id="file" type="file" accept="image/*,video/*"></details></section>`;
  const el=id=>ui.getElementById(id);
  const clampPos=(left,top)=>{
    const w=host.offsetWidth||334,h=host.offsetHeight||260;
    return {left:Math.max(0,Math.min(left,window.innerWidth-w)),top:Math.max(0,Math.min(top,window.innerHeight-h))};
  };
  const applyPos=(left,top)=>{const p=clampPos(left,top);host.style.left=p.left+'px';host.style.top=p.top+'px';return p;};
  chrome.storage?.local?.get?.('panelPos').then?.(d=>{if(d?.panelPos)applyPos(d.panelPos.left,d.panelPos.top);}).catch?.(()=>{});
  const headerBar=ui.querySelector('header');
  let drag=null;
  headerBar.addEventListener('pointerdown',e=>{
    if(e.button!==0||e.target.closest('button,select,input,textarea'))return;
    const r=host.getBoundingClientRect();
    drag={dx:e.clientX-r.left,dy:e.clientY-r.top,id:e.pointerId};
    headerBar.setPointerCapture?.(e.pointerId);
  });
  headerBar.addEventListener('pointermove',e=>{
    if(!drag||e.pointerId!==drag.id)return;
    applyPos(e.clientX-drag.dx,e.clientY-drag.dy);
  });
  const endDrag=e=>{
    if(!drag||e.pointerId!==drag.id)return;
    const pos=applyPos(e.clientX-drag.dx,e.clientY-drag.dy);
    drag=null;
    chrome.storage?.local?.set?.({panelPos:pos}).catch?.(()=>{});
  };
  headerBar.addEventListener('pointerup',endDrag);
  headerBar.addEventListener('pointercancel',endDrag);
  ui.querySelector('header b').textContent='私信助手 '+(chrome.runtime.getManifest?.().version||'0.2.4');
  const say=text=>el('status').textContent=text;
  const inboxButton=document.createElement('button');
  inboxButton.id='inbox';
  inboxButton.textContent='开启免绑定自动回复';
  el('bind').before(inboxButton);
  let inbox=false, opening=null, working=0;
  const previews=new Map(), queue=new Map(), processed=new Set(), lastReplied=new Map();
  function stopInbox(){
    inbox=false;opening=null;queue.clear();previews.clear();lastReplied.clear();
    inboxButton.textContent='开启免绑定自动回复';
    if(releaseMonitor){releaseMonitor();releaseMonitor=null;}
  }
  let releaseMonitor=null;
  let binding, pick, previous=[], revision=0, timer, draftStamp, awaiting, activeUrl;
  const steps=['点击当前聊天顶部的联系人名称','点击对方一条文字消息的气泡','点击自己一条文字消息的气泡','点击聊天输入框','点击发送按钮'];
  const visible=node=>node?.isConnected && node.getBoundingClientRect().width>0 && node.getBoundingClientRect().height>0;
  function pause(message) {
    stopInbox();
    revision++; clearTimeout(timer); el('mode').value='off'; draftStamp=null; awaiting=null; say(message);
  }
  function invalidate(message) {binding=null; previous=[]; pause(message);}
  chrome.runtime.onMessage.addListener(msg=>{
    if(msg.type==='show') host.style.display=host.style.display==='none'?'block':'none';
  });
  el('settings').onclick=()=>chrome.runtime.sendMessage({type:'settings'});
  function bindCurrent() {
    const root=document.querySelector('#imSaasContainerId');
    if(!root)return false;
    const single=selector=>{
      const nodes=[...root.querySelectorAll(selector)].filter(visible);
      return nodes.length===1?nodes[0]:null;
    };
    const list=single('.messageMessageListlist');
    const title=single('.StackLayoutStackChatHeadertitle');
    const editor=single('[contenteditable=true][data-placeholder="发送消息"]');
    if(!list||!title?.innerText.trim()||!editor)return false;
    binding={list,title,name:title.innerText.trim(),editor,native:true};
    activeUrl=location.href;
    previous=rows();
    say('已绑定 '+binding.name+'。请选择草稿或自动回复。');
    return true;
  }
  el('bind').onclick=()=>{invalidate(steps[0]);pick=null;el('draft').value='';if(!bindCurrent())pick=[];};
  function bind(nodes) {
    const [title,incoming,outgoing,input,send]=nodes;
    let list=incoming.parentElement;
    while(list && !list.contains(outgoing)) list=list.parentElement;
    if(!list || list.contains(title) || list.contains(input) || !title.innerText.trim()) throw Error('请选同一聊天列表中两侧的气泡及独立的联系人名称。');
    const editor=input.closest('textarea,input,[contenteditable=true]');
    if(!editor) throw Error('输入框识别失败。');
    const button=send.closest('button,[role=button]')||send;
    function selector(sample) {
      const box=sample.getBoundingClientRect(), bounds=list.getBoundingClientRect();
      const left=box.left-bounds.left, right=bounds.right-box.right;
      return {tag:sample.localName,classes:[...sample.classList],left,right};
    }
    const a=selector(incoming),b=selector(outgoing);
    if (b.right+12>=a.right || a.left+12>=b.left) throw Error('两侧气泡位置无法区分，请重新点选左右两侧的文字气泡。');
    binding={title,name:title.innerText.trim(),list,editor,button,a,b};
    activeUrl=location.href;
    previous=rows();
    say('已绑定 '+binding.name+'。请选择草稿或自动回复。');
  }
  document.addEventListener('click',event=>{
    if(!pick || event.composedPath().includes(host)) return;
    event.preventDefault();event.stopImmediatePropagation();
    pick.push(event.target);
    if(pick.length<5) say(steps[pick.length]);
    else {const nodes=pick;pick=null;try{bind(nodes);}catch(e){invalidate(e.message);}}
  },true);
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&pick){pick=null;pause('已取消绑定。');}
    if(e.isTrusted&&binding?.editor.contains(e.target)) pause('你已接手会话。');
  },true);
  document.addEventListener('input',e=>{if(!filling&&e.isTrusted&&binding?.editor.contains(e.target)) pause('你已接手会话。');},true);
  function valid() {
    return binding && location.href===activeUrl && visible(binding.title) && binding.title.innerText.trim()===binding.name && visible(binding.list) && visible(binding.editor);
  }
  function rows() {
    if(binding.native){
      const list=binding.list;
      const messages=[...list.querySelectorAll('[data-message-server-id]')];
      if(getComputedStyle(list).flexDirection==='column-reverse')messages.reverse();
      return messages.flatMap(row=>{
        if(row.classList.contains('messageMessageBoxisFullRowCenterMessage'))return [];
        const content=row.querySelector('[data-e2e="msg-item-content"]');
        const box=row.querySelector('.messageMessageBoxcontentBox');
        const body=content||box;
        const avatar=box?.querySelector('[data-apm-action="个人页卡片"],.messageMessageBoxstackLayoutHideAvatar');
        const bubble=body?.getBoundingClientRect(), face=avatar?.getBoundingClientRect(), boxRect=box?.getBoundingClientRect();
        let role='unknown';
        if(body && (box?.classList.contains('messageMessageBoxisFromMe') || row.querySelector('.MessageBoxContentisFromMe'))){
          role='assistant';
        } else if(face&&bubble&&face.width&&bubble.width){
          if(face.right<=bubble.left+1)role='user';
          else if(face.left>=bubble.right-1)role='assistant';
          else if(!content&&boxRect?.width)role=face.left<boxRect.left+boxRect.width/2?'user':'assistant';
        }
        const text=(content?content.innerText:body?.innerText||'').trim();
        const media=[...(body?.querySelectorAll('video,img')||[])].filter(n=>visible(n)&&!n.closest('[data-apm-action="个人页卡片"],.messageMessageBoxstackLayoutHideAvatar,[class*="avatar" i]'));
        const linked=!!body?.querySelector('a[href*="/video/"],a[href*="/note/"],[class*="video" i],[class*="share" i],[class*="card" i]');
        return [{key:row.dataset.messageServerId,text,media,role,linked}];
      });
    }
    const {list,a,b}=binding, bounds=list.getBoundingClientRect();
    const matches=(node,sample)=>node.localName===sample.tag && sample.classes.every(c=>node.classList.contains(c));
    return [...list.children].filter(visible).map(row=>{
      const elements=[row,...row.querySelectorAll(a.tag+','+b.tag)].filter(visible);
      const left=elements.some(n=>matches(n,a)&&Math.abs(n.getBoundingClientRect().left-bounds.left-a.left)<9);
      const right=elements.some(n=>matches(n,b)&&Math.abs(bounds.right-n.getBoundingClientRect().right-b.right)<9);
      const text=row.innerText.trim();
      const media=[...row.querySelectorAll('video,img')].filter(n=>visible(n)&&!n.closest('[class*="avatar" i]')&&(n.localName==='video'||n.getBoundingClientRect().width>=60));
      const linked=!!row.querySelector('a[href*="/video/"],a[href*="/note/"],[class*="video" i]');
      const role=left===right?'unknown':left?'user':'assistant';
      const key=JSON.stringify([text,role,linked,media.map(n=>n.currentSrc||n.src)]);
      return {text,role,media,linked,key};
    });
  }
  function stamp(items){return JSON.stringify(items.map(r=>r.key));}
  const value=()=>(binding.editor.value??binding.editor.innerText).replace(/[\u200b\ufeff]/g,'');
  // Douyin's editor and message bubbles can render extra line breaks between paragraphs.
  const normalize=text=>text.replace(/[\u200b\ufeff]/g,'').replace(/\s+/g,' ').trim();
  const stripVisual=text=>normalize(text).replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu,'').replace(/\s+/g,' ').trim();
  const sameReply=(actual,expected)=>{
    const a=normalize(actual),b=normalize(expected);
    if(a===b)return true;
    const sa=stripVisual(actual),sb=stripVisual(expected);
    return sa.length>=4&&sa===sb;
  };
  let filling=false;
  function send(reply,expected) {
    if(!valid() || !expected || stamp(rows())!==expected || value().trim()) throw Error('会话、消息或输入框已变化，请重新检查。');
    const {editor}=binding;
    if(binding.native){
      filling=true;
      try{editor.focus();document.execCommand('insertText',false,reply);}finally{filling=false;}
    } else {
    if ('value' in editor) {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor),'value').set.call(editor,reply);
    } else {editor.focus();editor.textContent=reply;}
    editor.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:reply}));
    }
    const button=binding.native?editor.closest('.messageMsgInputinputRow')?.querySelector('.e2e-send-msg-btn'):binding.button;
    if(!valid()||!visible(button)||normalize(value())!==normalize(reply)||stamp(rows())!==expected||button.disabled||button.getAttribute('aria-disabled')==='true') throw Error('请核对聊天输入框并手动发送。');
    if(inbox)processed.add(rows().at(-1).key);
    awaiting={reply,at:Date.now()};draftStamp=null;button.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));say('正在确认发送结果…');
  }
  async function encode(blob) {
    if (!/^(image|video)\//.test(blob.type)||blob.size>12*1024*1024||!blob.size) throw Error('请选择 12 MB 以内的原图或短视频。');
    const url=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob);});
    const kind=blob.type.startsWith('video')?'video_url':'image_url';
    return {type:kind,[kind]:{url}};
  }
  async function generate() {
    if(awaiting) throw Error('上一条回复正在确认，请先核对会话。');
    if (!valid()) throw Error('请重新绑定当前会话。');
    const items=rows(), expected=stamp(items), token=++revision;
    let start=items.length;
    while(start && items[start-1].role==='user') start--;
    const file=el('file').files[0];
    if(start===items.length && !(file && items.at(-1)?.role==='unknown')) throw Error('最近一条未识别为对方来信，请核对气泡绑定。');
    if(start===items.length) start--;
    const batch=items.slice(start);
    const hasCard=batch.some(r=>r.linked);
    const bodyText=batch.map(r=>r.text).filter(Boolean).join('\n');
    const parts=[{type:'text',text:(hasCard?'[对方分享了一个抖音视频作品]\n':'')+bodyText||(hasCard?'对方分享了一个抖音视频作品，请自然地简短回复。':'请结合对方发来的媒体自然地回复。')}];
    const attachments=[];
    if(file) attachments.push(file);
    else for(const row of batch){
      if(!row.text&&!row.media.length&&!row.linked) throw Error('未读取到消息内容，请补充原图或视频。');
      for(const n of row.media){
        if(attachments.length>=4){if(row.linked)break; throw Error('同批媒体过多，请人工处理。');}
        const url=n.currentSrc||n.src;
        if(!url){if(row.linked)continue; throw Error('无法读取媒体，请在面板中补充文件。');}
        try{
          const response=await fetch(url,{credentials:'omit',signal:AbortSignal.timeout(15000)});
          if(!response.ok) throw Error('媒体读取失败，请补充文件。');
          attachments.push(await response.blob());
        }catch(e){if(!row.linked)throw e;}
      }
    }
    if(attachments.reduce((s,f)=>s+f.size,0)>12*1024*1024) throw Error('同批媒体超过 12 MB，请缩短视频或压缩图片。');
    for(const attachment of attachments) parts.push(await encode(attachment));
    if(token!==revision||!valid()||stamp(rows())!==expected)return;
    el('media').textContent=attachments.length?'送入模型：'+attachments.map(f=>f.type+' · '+Math.ceil(f.size/1024)+' KB').join('，'):'送入模型：文字';
    say('正在生成回复…');
    const history=items.slice(Math.max(0,start-16),start).filter(r=>r.role!=='unknown'&&r.text).map(r=>({role:r.role,content:r.text.slice(-2000)}));
    const result=await chrome.runtime.sendMessage({type:'generate',history,parts});
    if(token!==revision||!valid()||stamp(rows())!==expected)return;
    if(result.error)throw Error(result.error);
    el('draft').value=result.reply;draftStamp=expected;el('file').value='';
    if(el('mode').value==='auto'&&!file) send(result.reply,expected);
    else say('草稿已生成，可修改后发送。');
  }
  function run(){timer=null;working++;const task=generate(),token=revision;task.catch(e=>{if(token===revision)pause(e.message||'媒体读取失败，可手动补充文件。');}).finally(()=>working--);}
  el('retry').onclick=()=>{clearTimeout(timer);run();};
  el('send').onclick=()=>{try{if(el('draft').value.trim())send(el('draft').value.trim(),draftStamp);}catch(e){pause(e.message);}};
  el('mode').onchange=()=>{
    stopInbox();
    revision++;clearTimeout(timer);draftStamp=null;
    if(!valid()){invalidate('请先绑定当前会话。');return;}
    previous=rows();say(el('mode').value==='off'?'已暂停。':'正在等待 '+binding.name+' 的新消息。');
  };
  function contacts(){
    return [...document.querySelectorAll('#imSaasContainerId [data-e2e="conversation-item"]')].filter(visible).map(node=>{
      const text=selector=>node.querySelector(selector)?.innerText.trim()||'';
      const name=text('.conversationConversationItemtitle'),hint=text('.ConversationItemHinttextBox');
      const time=text('.ConversationItemTagNextToTitletimeStr');
      const unread=text('[class*="unread" i],.semi-badge-count');
      return {node,target:node.querySelector('.ConversationItemHinttextBox')||node,name,hint,time,signal:JSON.stringify([hint,unread,time==='刚刚']),unread};
    }).filter(c=>c.name);
  }
  inboxButton.onclick=async()=>{
    if(inbox){pause('免绑定自动回复已关闭。');return;}
    const people=contacts();
    if(!people.length){say('请先在抖音网页展开「消息」，保持会话列表可见。');return;}
    invalidate('');pick=null;timer=null;el('file').value='';el('draft').value='';
    if(navigator.locks){
      const granted=await new Promise(resolve=>{
        navigator.locks.request('douyin-inbox-auto-reply',{ifAvailable:true},lock=>{
          resolve(Boolean(lock));if(lock)return new Promise(release=>{releaseMonitor=release;});
        }).catch(()=>resolve(false));
      });
      if(!granted){say('另一个标签页正在监听，或浏览器未授予监听锁。');return;}
    }
    for(const c of people){
      previews.set(c.name,c.signal);
      if(c.hint && Number.parseInt(c.unread,10)>0 && people.filter(p=>p.name===c.name).length===1)queue.set(c.name,c.hint);
    }
    bindCurrent();inbox=true;el('mode').value='auto';
    inboxButton.textContent='关闭免绑定自动回复';say('正在监听消息列表中的新来信。');
  };
  document.addEventListener('pointerdown',e=>{
    if(!inbox || !e.isTrusted || e.composedPath().includes(host) || !e.target.closest('#imSaasContainerId'))return;
    const expected=opening && contacts().find(c=>c.name===opening.name && c.hint===opening.hint);
    if(expected?.node.contains(e.target)){
      opening.until=Date.now()+8000;
      opening.retried=true;
      opening.waitingForClick=false;
      return;
    }
    pause('你已接手，免绑定自动回复已暂停。');
  },true);
  function openPreview(target){
    const rect=target.getBoundingClientRect();
    const point={clientX:Math.round(rect.left+rect.width/2),clientY:Math.round(rect.top+rect.height/2)};
    const event={...point,bubbles:true,cancelable:true,composed:true,button:0};
    target.dispatchEvent(new PointerEvent('pointerdown',{...event,pointerType:'mouse',pointerId:1,isPrimary:true,buttons:1}));
    target.dispatchEvent(new MouseEvent('mousedown',{...event,buttons:1}));
    target.dispatchEvent(new PointerEvent('pointerup',{...event,pointerType:'mouse',pointerId:1,isPrimary:true}));
    target.dispatchEvent(new MouseEvent('mouseup',event));
    target.dispatchEvent(new MouseEvent('click',event));
  }
  function findBackButton(){
    const root=document.querySelector('#imSaasContainerId');
    if(!root)return null;
    const title=[...root.querySelectorAll('.StackLayoutStackChatHeadertitle')].find(visible);
    if(!title)return null;
    const titleRect=title.getBoundingClientRect();
    let header=title.parentElement;
    for(let i=0;i<4&&header&&header!==root;i++){
      const explicit=[...header.querySelectorAll('[data-e2e*="back" i],[aria-label*="返回"],[title*="返回"],[class*="back" i]')].filter(n=>visible(n)&&n.getBoundingClientRect().right<=titleRect.left+8);
      if(explicit.length)return explicit[0];
      const candidates=[...header.querySelectorAll('button,[role="button"],a,svg,span,div')].filter(n=>{
        if(!visible(n)||n===title||n.contains(title)||title.contains(n)||n.matches('img')||n.querySelector('img'))return false;
        const r=n.getBoundingClientRect();
        return r.width>=12&&r.width<=48&&r.height>=12&&r.height<=48&&r.right<=titleRect.left+8&&Math.abs((r.top+r.height/2)-(titleRect.top+titleRect.height/2))<24;
      });
      if(candidates.length){
        candidates.sort((a,b)=>a.getBoundingClientRect().left-b.getBoundingClientRect().left);
        return candidates[0];
      }
      header=header.parentElement;
    }
    return null;
  }
  function returnToList(name,reply){
    if(name&&reply)lastReplied.set(name,normalize(reply));
    const back=findBackButton();
    binding=null;previous=[];draftStamp=null;clearTimeout(timer);
    if(back){openPreview(back);say('回复已在会话中显示，已返回消息列表继续监听。');return;}
    say(contacts().length?'回复已在会话中显示，继续监听消息列表。':'回复已在会话中显示，请返回消息列表以继续监听。');
  }
  function monitor(){
    const people=contacts();
    if(!people.length&&!opening&&!valid()){say('等待消息列表展开，免绑定监听仍开启。');return false;}
    for(const c of people){
      const last=previews.get(c.name);
      previews.set(c.name,c.signal);
      if(lastReplied.has(c.name)){
        const sent=lastReplied.get(c.name);
        const hintNorm=normalize(c.hint).replace(/…$|\.\.\.$/,'');
        if(!c.unread&&hintNorm&&(sent===hintNorm||sent.startsWith(hintNorm))){
          lastReplied.delete(c.name);
          continue;
        }
        if(last!==c.signal)lastReplied.delete(c.name);
      }
      if(last!==c.signal && (c.unread||c.time==='刚刚'||(last&&JSON.parse(last)[0]!==c.hint)) && people.filter(p=>p.name===c.name).length===1 && c.hint && (c.name!==binding?.name || !valid()))queue.set(c.name,c.hint);
    }
    if(opening){
      if(queue.has(opening.name)){
        opening.hint=queue.get(opening.name);
        queue.delete(opening.name);
      }
      const title=[...document.querySelectorAll('#imSaasContainerId .StackLayoutStackChatHeadertitle')].find(n=>visible(n)&&n.innerText.trim()===opening.name);
      if(title && bindCurrent() && binding.name===opening.name){
        const latest=previous.at(-1);
        const hintPlain=opening.hint.replace(/^\[.*?\]\s*/,'').replace(/…$|\.\.\.$/,'').trim();
        const hintMatched=latest && (sameReply(latest.text,opening.hint) || ((latest.media.length||latest.linked) && /^\[.*(图片|视频|作品|分享|卡片).*\]|^分享/.test(opening.hint)) || (latest.linked && latest.text && ((hintPlain&&latest.text.includes(hintPlain)) || opening.hint.includes(latest.text.slice(0,8)))));
        if(latest && latest.role==='user' && !processed.has(latest.key) && hintMatched && !value().trim()){
          opening=null;timer=setTimeout(run,1800);return false;
        }
        if(processed.has(latest?.key) || (latest?.role==='assistant'&&latest.text===opening.hint)){opening=null;return false;}
      }
      if(!title && !opening.retried && Date.now()>opening.until-5500){
        const match=people.filter(c=>c.name===opening.name&&c.hint===opening.hint);
        if(match.length===1){opening.retried=true;openPreview(match[0].target);}
      }
      if(opening && Date.now()>opening.until && !opening.waitingForClick){
        if(title){say('会话已打开，无法核对来信方向或正文：'+opening.name);binding=null;opening=null;}
        else {
          opening.waitingForClick=true;
          say('抖音未打开会话。点一下「'+opening.name+'」的消息预览，助手会继续回复。');
        }
      }
      return false;
    }
    if(binding && valid() && stamp(rows())!==stamp(previous))return true;
    if(!working&&!awaiting&&!timer&&queue.size){
      if(binding&&valid()&&value().trim()){pause('输入框已有草稿，已暂停。');return false;}
      const [name,hint]=queue.entries().next().value;queue.delete(name);
      const matches=people.filter(c=>c.name===name && c.hint===hint);
      if(matches.length===1){
        revision++;binding=null;draftStamp=null;el('draft').value='';el('file').value='';
        opening={name,hint,until:Date.now()+8000};openPreview(matches[0].target);say('正在核对 '+name+' 的来信。');
      }
      return false;
    }
    return true;
  }
  setInterval(()=>{
    if(inbox&&!monitor())return;
    if(!binding)return;
    if(!valid()){
      if(inbox&&!awaiting){binding=null;previous=[];draftStamp=null;clearTimeout(timer);return;}
      invalidate('页面或联系人已变化，请重新绑定。');return;
    }
    const current=rows();
    if(awaiting && Date.now()-awaiting.at>15000){pause('未确认发送结果，请在会话中核对。');return;}
    if(stamp(previous)===stamp(current))return;
    const lastKey=previous.at(-1)?.key;
    const boundary=lastKey ? current.findIndex(r=>r.key===lastKey) : -1;
    const fresh=current.slice(boundary+1);
    const known=new Set(previous.map(r=>r.key));
    const appended=binding.native
      ? (!lastKey || boundary>=0) && fresh.every(r=>!known.has(r.key))
      : current.length>previous.length&&previous.every((r,i)=>current[i].key===r.key);
    previous=current;revision++;draftStamp=null;clearTimeout(timer);el('file').value='';el('draft').value='';
    if(!appended){pause('消息列表已刷新，请核对后恢复。');return;}
    if(awaiting){
      const receipt=fresh.findIndex(r=>r.role==='assistant'&&sameReply(r.text,awaiting.reply));
      if(receipt>=0){
        const repliedText=awaiting.reply;
        awaiting=null;
        fresh.splice(receipt,1);
        say('回复已在会话中显示。');
        // If the reply is last, don't generate another answer to the same batch.
        if(fresh.length && current.at(-1)?.role==='assistant' && fresh.every(r=>r.role==='user')){
          if(inbox)returnToList(binding.name,repliedText);
          return;
        }
        if(!fresh.length){
          if(inbox)returnToList(binding.name,repliedText);
          return;
        }
      }
    }
    if(!fresh.length)return;
    if(awaiting){say('等待本次回复显示在会话中…');return;}
    if(fresh.some(r=>r.role==='assistant')){pause('检测到一条未匹配的本人消息，已暂停。');return;}
    if(fresh.some(r=>r.role!=='user')){pause('发现无法判断收发方向的消息，已暂停。');return;}
    if(el('mode').value!=='off')timer=setTimeout(run,1800);
  },800);
})();
