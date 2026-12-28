// Original Agent Bus avatar artwork. The provider badge is layered separately.
const palettes = {
  codex: ['#ebf5ff','#91e4ff','#3478ff','#193ca2','#101f4a'],
  claude: ['#fff4e9','#ffad79','#ed754b','#b03e27','#532115'],
  antigravity: ['#eff3ff','#ffffff','#c1d7ff','#7786ed','#272758'],
  openai: ['#e7fbf4','#91f5d4','#22b89f','#077f77','#073e43'],
  gemini: ['#f3eeff','#9fefff','#8184ff','#ab47cb','#2b205d'],
  cursor: ['#edf0f6','#ffffff','#a9b8cd','#59637e','#181f31'],
  dot: ['#f6f5fb','#ffa5ec','#ae65f9','#7140ca','#151417'],
  muse: ['#e8f5ff','#97f5ff','#208cff','#0038ca','#052578'],
  grokbot: ['#eceff3','#58626d','#20232a','#060609','#161821'],
  bus: ['#e4f8f7','#80f9ec','#18c2ce','#067db0','#063e55']
};
const lift = '<path fill="#fff" opacity=".65" d="M21 39q3-12 17-12q4 0 3 4q-11 0-16 10z"/>';
const visor = '<rect x="20" y="34" width="60" height="40" rx="17" fill="currentColor"/><path d="M29 43q20-7 42 0" fill="none" stroke="#fff" opacity=".17" stroke-width="4"/>';
const antenna = '<path d="M50 28V13" stroke="currentColor" stroke-width="5"/><circle cx="50" cy="12" r="7" fill="url(#coat)"/><circle cx="48" cy="10" r="2" fill="white"/>';
const portraits = {
  codex: '<rect x="5" y="38" width="90" height="29" rx="10" fill="url(#coat)"/><rect x="12" y="20" width="76" height="63" rx="23" fill="url(#coat)"/>'+lift+visor,
  claude: '<path fill="url(#coat)" d="M14 23h72v21h10v17H86v10H76v15H65V71h-6v15H47V71H35v15H24V71H14V61H4V44h10z"/><path fill="#fff" opacity=".35" d="M14 23h72v5H14z"/><path fill="#aa4026" d="M4 57h10v4H4zm82 0h10v4H86z"/>',
  antigravity: '<path d="M14 55L5 22Q4 16 11 20L32 31M86 55l9-33q1-6-6-2L68 31" fill="url(#rain)"/><path d="M12 60C12 25 31 12 50 12S88 25 88 60C88 86 12 86 12 60" fill="url(#coat)" stroke="#7180c7" stroke-width="2"/><path d="M9 59Q23 21 50 21T91 59" fill="none" stroke="url(#rain)" stroke-width="10"/>'+visor,
  openai: Array.from({length:6},(_,i)=>'<ellipse cx="50" cy="33" rx="22" ry="26" transform="rotate('+i*60+' 50 51)" fill="url(#coat)" stroke="#048f79" stroke-width="1.4"/>').join('')+'<circle cx="50" cy="52" r="29" fill="#eafff9" stroke="#087b70" stroke-width="3"/>',
  gemini: '<path fill="url(#coat)" d="M46 8q4-10 8 0Q61 35 92 44q13 5 0 10Q61 61 55 92q-5 12-10 0Q39 61 8 54q-13-5 0-10Q39 35 46 8"/><path fill="#fff" opacity=".66" d="M49 18Q46 39 23 46Q42 36 49 18"/><path fill="#d15ecd" d="M83 4q1 9 11 11-10 1-11 11-2-10-11-11 9-2 11-11"/>',
  cursor: '<path fill="url(#coat)" stroke="currentColor" stroke-width="3" d="M50 7L90 27V72L50 94 10 72V27Z"/><path fill="currentColor" d="M10 27L50 37 90 27V72L50 94 10 72z"/><path fill="#fff" opacity=".12" d="M50 37v57l40-22V27z"/><path fill="white" d="M11 27L50 8 70 18 34 32z"/>',
  muse: '<path fill="url(#coat)" d="M7 56C7 32 20 8 32 8Q44 8 43 27Q54 5 65 11Q73 15 71 29C86 8 99 41 91 63C85 85 66 91 45 88Q7 87 7 56Z"/>'+
    '<path fill="#e7f9ff" d="M20 56C20 39 31 34 50 34S80 41 80 56Q80 76 50 76T20 56Z"/>'+
    '<path fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".63" d="M16 37Q19 21 29 16M50 26Q54 18 60 17"/>',
  grokbot: '<path d="M32 31L9 19L13 51M68 31L91 19L87 51" fill="#111216"/>'+
    '<circle cx="50" cy="50" r="39" fill="url(#coat)"/><path fill="#fafafa" d="M18 62Q49 87 88 21L82 36Q49 85 18 62Z"/>'+
    '<path fill="#15151b" d="M19 48L33 37H70L81 50L68 65H32Z"/><path stroke="#b5c3cf" stroke-width="3" fill="none" d="M18 42Q23 26 37 23M77 69L89 55"/>',
  bus: '<rect x="4" y="43" width="92" height="19" rx="6" fill="currentColor"/><rect x="20" y="66" width="14" height="25" rx="6" fill="currentColor"/><rect x="66" y="66" width="14" height="25" rx="6" fill="currentColor"/><rect x="12" y="15" width="76" height="69" rx="19" fill="url(#coat)"/><rect x="34" y="21" width="32" height="6" rx="3" fill="#fff"/><rect x="18" y="31" width="64" height="38" rx="11" fill="currentColor"/><path stroke="#fdf290" stroke-width="6" d="M22 76h9m38 0h9"/>'
};

const extras = [
  '',
  '<path d="M9 54C0 2 100 2 91 54" fill="none" stroke="currentColor" stroke-width="7"/><rect x="3" y="41" width="15" height="28" rx="7" fill="currentColor"/><rect x="82" y="41" width="15" height="28" rx="7" fill="currentColor"/><path d="M87 60Q86 82 63 77" fill="none" stroke="currentColor" stroke-width="4"/><rect fill="#ffbe32" x="56" y="73" width="13" height="8" rx="4"/>',
  '<g transform="rotate(-5 50 23)"><path fill="#182442" d="M17 29Q20 4 50 4T83 29z"/><path fill="#435275" d="M17 26Q75 14 96 29Q99 34 81 34L17 31z"/><path d="M42 12l5 4-5 4m10 0h7" fill="none" stroke="white" stroke-width="3"/></g>',
  '<path fill="#ffc74b" stroke="#bd631b" stroke-width="2" d="M28 28L23 6 39 16 50 2 61 16 77 6 72 28z"/><path fill="white" d="M46 18l4-5 4 5-4 5z"/>',
  '<g transform="rotate(5 50 20)"><circle fill="#ffa74c" cx="50" cy="9" r="8"/><path fill="#ffba52" d="M19 29Q23 10 50 10T81 29Z"/><rect x="15" y="23" width="70" height="11" rx="5" fill="#e56438"/><path stroke="#fff1c5" stroke-width="3" d="M24 29h52"/></g>',
  '<g fill="#ffce53"><path d="M9 5Q10 13 17 14Q10 15 9 23Q8 15 1 14Q8 13 9 5M87 1Q89 11 98 12Q89 14 87 23Q85 14 76 12Q85 10 87 1"/></g>'
];

// Dots have different silhouettes, not just hats over a shared portrait.
// Use radial shading for the soft forms and leave the lower left clear for the badge.
const dotColors = [
  ['#67dfff','#1287ff','#0843c9'], ['#e598ff','#9c34ef','#6207c3'],
  ['#ff9bf3','#fc2eb4','#bb0a8a'], ['#fff487','#ffcb35','#ec8510'],
  ['#e1ff94','#acea37','#64ae1d'], ['#ffbe8d','#ff734f','#d9334b']
];
const dotGradients=dotColors.map(([a,b,c],i)=>
  '<radialGradient id="d'+i+'" cx=".4" cy=".28" r=".76"><stop stop-color="'+a+'"/><stop offset=".62" stop-color="'+b+'"/><stop offset="1" stop-color="'+c+'"/></radialGradient>'
).join('');
const dotEyes='<ellipse cx="42" cy="52" rx="4.6" ry="9"/><ellipse cx="64" cy="52" rx="4.6" ry="9"/>';
function sparkle(x){
  return '<g transform="translate('+x+' 54)"><rect x="-9" y="-14" width="18" height="28" rx="9"/><path fill="white" d="M-1-11Q0-5 6-4Q0-2-1 3Q-3-2-8-4Q-3-5-1-11"/><circle fill="white" cx="4" cy="5" r="2.5"/></g>';
}
const dots=[
  '<path fill="url(#d0)" d="M20 48C12 20 73 10 82 28Q90 39 81 48C104 61 82 81 64 78C60 98 12 91 18 70C3 66 5 52 20 48Z"/>'+
    '<g transform="rotate(-16 43 21)"><circle cx="43" cy="10" r="6"/><path d="M9 24C8 4 77 1 78 24Q78 34 43 31T9 24Z"/></g>'+dotEyes,
  '<ellipse fill="url(#d1)" cx="59" cy="25" rx="11" ry="18" transform="rotate(24 59 25)"/><ellipse fill="url(#d1)" cx="47" cy="20" rx="11" ry="18" transform="rotate(-12 47 20)"/>'+
    '<circle fill="url(#d1)" cx="50" cy="55" r="36"/><path d="M9 57C9 1 91 1 91 57" stroke="#afcb00" stroke-width="4" fill="none"/>'+
    '<g fill="#c4e109" stroke="#98b708"><rect x="3" y="45" width="14" height="27" rx="6"/><rect x="83" y="45" width="14" height="27" rx="6"/></g>'+sparkle(38)+sparkle(62),
  '<path fill="url(#d2)" d="M50 25C17-12-26 50 50 91C126 50 83-12 50 25"/>'+
    '<path d="M13 45H88" stroke="#14111e" stroke-width="3"/><circle cx="35" cy="46" r="12"/><circle cx="68" cy="46" r="12"/>',
  '<path fill="url(#d3)" d="M26 28C34 3 65 2 74 28L91 66Q101 95 50 89Q0 95 9 66Z"/>'+
    '<g stroke="#151417" stroke-width="3.5" fill="none"><circle cx="37" cy="49" r="13"/><circle cx="68" cy="49" r="13"/><path d="M15 46H24M50 47Q53 44 55 47M81 46H86M31 47q6 13 12 0M62 47q6 13 12 0"/></g>',
  '<path fill="url(#d4)" d="M12 53C9 33 17 13 33 13Q45 12 50 25Q60 7 76 17Q88 25 87 48Q104 87 55 89Q1 91 12 53"/>'+
    '<circle fill="#fff" cx="35" cy="33" r="12"/><circle fill="#fff" cx="68" cy="33" r="12"/><circle cx="39" cy="35" r="7"/><circle cx="72" cy="35" r="7"/>',
  '<path fill="url(#d5)" d="M39 12Q50-4 61 12L70 28L89 32Q104 36 91 50L79 62L81 80Q82 96 66 88L50 80L34 88Q18 96 19 80L21 62L9 50Q-4 36 11 32L30 28Z"/>'+
    sparkle(38)+sparkle(62)
];

function face(family, index) {
  const screen = ['codex','antigravity','cursor','bus','grokbot'].includes(family);
  const ink = screen ? '#eaffff' : 'currentColor';
  const light = screen ? '#86f5ff' : '#fff';
  const eye = family === 'claude' ? '<rect x="-4" y="-9" width="8" height="17"/>' :
    '<ellipse rx="5" ry="8"/><circle fill="'+light+'" cx="-1" cy="-3" r="1.7"/>';
  const happy = '<path d="M-6 1q6-12 12 0" fill="none" stroke="'+ink+'" stroke-width="4"/>';
  const smile = '<path d="M-5 7q5 6 10 0" stroke="'+ink+'" fill="none" stroke-width="3"/>';
  const eyes = '<g transform="translate(-14 0)">'+(index===4?happy:eye)+'</g><g transform="translate(14 0)">'+([1,4].includes(index)?happy:eye)+'</g>';
  const glasses = '<path d="M-29-7H29L26 3Q17 16 5 5L2-2H-2L-5 5Q-17 16-26 3Z" stroke="#c1edff" stroke-width="2" fill="#11192c"/><path d="M-18-4l-4 6m37-6-4 6m11-6-4 6" stroke="#fff" stroke-width="2"/>';
  const stars = '<path fill="#fff498" stroke="#814b28" stroke-width="1" d="M-14-11l3 7 7 3-7 3-3 7-3-7-7-3 7-3ZM14-11l3 7 7 3-7 3-3 7-3-7-7-3 7-3Z"/>';
  return '<g transform="translate(50 '+(family==='claude'?47:family==='cursor'?56:52)+')" fill="'+ink+'" stroke-linecap="round">'+
    (index===2?glasses:index===5?stars:eyes)+(index===5?'<ellipse cy="8" rx="4" ry="5"/>':index===2?'':smile)+
    (index===4?'<path d="M-22 6h6m32 0h6" stroke="#fc8b98" stroke-width="4"/>':'')+'</g>';
}

// A six-cell strip shares the base silhouette and gradient definitions.
export function mascotStyles() {
  return Object.entries(palettes).map(([family,[bg,top,mid,base,ink]])=>{
    const variants=extras.map((hat,i)=>{
      const art=family==='dot'?dots[i]:(family==='codex' && (i===0||i===5)?antenna:'')+'<use href="#head"/>'+hat+face(family,i);
      return '<g transform="translate('+i*100+' 0)" fill="'+ink+'">'+art+'</g>';
    }).join('');
    const strip='<svg xmlns="http://www.w3.org/2000/svg" width="600" height="100" viewBox="0 0 600 100" color="'+ink+'" stroke-linejoin="round"><defs>'+
      '<linearGradient id="coat" x2=".35" y2="1"><stop stop-color="'+top+'"/><stop offset=".72" stop-color="'+mid+'"/><stop offset="1" stop-color="'+base+'"/></linearGradient>'+
      '<linearGradient id="rain"><stop stop-color="#4285ff"/><stop offset=".3" stop-color="#22cd85"/><stop offset=".55" stop-color="#ffd02f"/><stop offset=".75" stop-color="#ff5362"/><stop offset="1" stop-color="#6045df"/></linearGradient>'+
      (family==='dot'?dotGradients:'<g id="head">'+portraits[family]+'</g>')+'</defs>'+variants+'</svg>';
    const selector='html[data-bus-v2=true] .bus-mark[data-mark^="pal-'+family+'-"]';
    return selector+'{background:'+bg+';--mark-ink:'+mid+'}'+selector+'::before{background-image:url("data:image/svg+xml;base64,'+Buffer.from(strip).toString('base64')+'")}';
  }).join('\n');
}
