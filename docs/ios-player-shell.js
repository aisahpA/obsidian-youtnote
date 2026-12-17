/* Youtnote's iOS playback shell.
   Obsidian on iOS is a Capacitor app on capacitor://localhost, and WKWebView
   adds no Referer to subresource requests from a non-http(s) parent (WebKit
   bug 169846). YouTube requires a Referer on embed requests since 2025-07-07,
   so a direct embed fails with error 153. This page is served from real https,
   so the nested YouTube iframe gets an https parent and the Referer is sent.
   The video id stays out of this page's URL: the host posts it after the shell
   reports ready, so the static host never sees which video is being played.
   enablejsapi lets the plugin seek/play/pause, unlike Obsidian's shell which
   can only reload. All other messages relay verbatim in YouTube iframe API
   format. */
(function(){
var YT='https://www.youtube-nocookie.com',frame=null;
function post(event){parent.postMessage(JSON.stringify(event),'*')}
function mount(v){
frame=document.createElement('iframe');
frame.src=YT+'/embed/'+encodeURIComponent(v)+'?enablejsapi=1&origin='+encodeURIComponent(location.origin)+'&playsinline=1&rel=0&autoplay=0';
frame.allow='accelerometer; autoplay; clipboard-write; encrypted-media; fullscreen; gyroscope; picture-in-picture; web-share';
frame.setAttribute('referrerpolicy','strict-origin-when-cross-origin');
frame.allowFullscreen=true;
// Report again once the inner window is ready; `load` alone fires too early.
frame.addEventListener('load',function(){post({event:'youtnote-shell-player-ready'})});
document.body.appendChild(frame);
post({event:'youtnote-shell-mounted'});
}
// Match by e.source, not e.origin: the host WebView is capacitor://localhost
// and cross-scheme origin checks can drop messages.
addEventListener('message',function(e){
if(e.source===parent){
var m=null;try{m=typeof e.data==='string'?JSON.parse(e.data):e.data}catch(err){}
if(m&&m.event==='youtnote-shell-load'){
if(!frame&&typeof m.v==='string'&&m.v)mount(m.v);
return}
if(frame&&frame.contentWindow)frame.contentWindow.postMessage(e.data,YT);
return}
if(frame&&e.source===frame.contentWindow)parent.postMessage(e.data,'*')
});
// Report readiness now: waiting for YouTube to initialise would look like a
// broken address and make the plugin fall back. The listener is already in
// place, so the host's load message and the YouTube `listening` message can
// arrive in the same tick.
post({event:'youtnote-shell-ready'});
})();
