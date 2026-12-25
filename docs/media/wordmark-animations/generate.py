import json
G=json.load(open(__file__.replace('generate.py', 'glyphs.json')))
uniq={o['n']:o['d'] for o in G}
DEFS='<svg width="0" height="0" aria-hidden="true" style="position: absolute"><defs>'+''.join(f'<path id="g-{n}" d="{d}"></path>' for n,d in uniq.items())+'<path id="g-tab" d="M12 56C9.8 56 8 54.2 8 52V20C8 18.3 9.3 17 11 17H13C16.5 17 16 10 19.5 10H26.5C30 10 29.5 17 33 17H50C51.1 17 52 17.9 52 19V52C52 54.2 50.2 56 48 56H12Z"></path></defs></svg>'
def u(o,dx=0,cls='',st=''):
  a=(f' class="{cls}"' if cls else '')+(f' style="{st}"' if st else '')
  return f'<g transform="translate({round(o["x"]+dx,1)} 0)"><use href="#g-{o["n"]}"{a}></use></g>'
word=''.join(u(o) for o in G)
def wrap(kind,body,w=534):
  return f'<svg class="wm {kind}" viewBox="0 -86 {w} 112" role="img" aria-label="Tabglutton" fill="currentColor">{body}</svg>'
def pts(p): return ' '.join(f'{round(x,1)},{round(y,1)}' for x,y in p)
# --- bite
def bite(s):
  c=lambda x,y,r:f'<circle cx="{x}" cy="{y}" r="{r}"></circle>'
  rest=''.join(c(*t) for t in[(513,-60,9.5),(518,-47.5,9),(522.5,-34.5,8.5),(531,-54,14),(536,-38,12)])
  def col(x,k):
    j=[0,-5,2,-4,3,-3]
    return f'<g class="c{k}">'+''.join(c(x+j[i],-66+i*15,10) for i in range(6))+f'<rect x="{x}" y="-90" width="{600-x}" height="110"></rect></g>'
  m=f'<mask id="bm{s}" maskUnits="userSpaceOnUse" x="-10" y="-100" width="700" height="140"><rect x="-10" y="-100" width="700" height="140" fill="#fff"></rect><g fill="#000"><g>{rest}</g><g class="cols">{col(507,1)}{col(470,2)}{col(438,3)}</g></g></mask>'
  cr=''
  for k,x in((1,512),(2,476),(3,444)):
    for i,(dx,dy,r,tx) in enumerate([(-3,-40,3.6,14),(4,-26,2.6,26),(-1,-12,4.2,4),(8,-34,2.2,36),(2,-4,2.8,18)]):
      cr+=f'<circle class="cr k{k} i{i}" cx="{x+dx}" cy="{dy}" r="{r}"></circle>'
  return wrap('bite',f'{m}<g class="jolt"><g mask="url(#bm{s})">{word}</g></g><g class="crumbs">{cr}</g>')
# --- gulp
def gulp(s):
  o=G[8];n=G[9];cx,cy=437.3,-25
  up=[(cx-4,cy)];R=44;t=3
  import math
  # toothed wedge, half-angle 34deg
  a=math.radians(43)
  def lip(sg):
    P=[]
    for i in range(t):
      r0=9+i*10.5; r1=r0+5.2
      P.append((cx+r0*math.cos(a),cy+sg*r0*math.sin(a)))
      # tooth points into the mouth
      P.append((cx+(r1+2)*math.cos(a*.36),cy+sg*(r1+2)*math.sin(a*.36)))
    P.append((cx+R*math.cos(a),cy+sg*R*math.sin(a)));return P
  poly=[(cx-6,cy)]+lip(-1)+lip(1)[::-1]
  m=f'<mask id="gm{s}" maskUnits="userSpaceOnUse" x="380" y="-90" width="130" height="130"><rect x="380" y="-90" width="130" height="130" fill="#fff"></rect><polygon class="maw" points="{pts(poly)}" fill="#000"></polygon></mask>'
  rest=''.join(u(x) for x in G[:6])
  tt=f'<g class="tt">{u(G[6])}{u(G[7])}</g>'
  return wrap('gulp',f'{m}{rest}{tt}<g class="n">{u(n)}</g><g class="o"><g mask="url(#gm{s})">{u(o)}<ellipse class="full" cx="{cx}" cy="{cy}" rx="22" ry="24"></ellipse></g></g>')
# --- stuffed
def stuffed(s):
  W=[0,.6,1.6,4,5.5,7.5,8,8.5,9.5,10];b='';dx=0;p=0
  for i,(o,w) in enumerate(zip(G,W)):
    dx+=(w+p)/2*.92;p=w
    b+=f'<g transform="translate({o["x"]} 0)"><use href="#g-{o["n"]}" class="fat f{i}"></use></g>'
  return wrap('stuffed',b,round(534+dx+4))
# --- jaws
def jaws(s):
  y=-27;p=32;A=11;z=[(-22+i*p/2, y+(A if i%2 else -A)) for i in range(38)]
  up=[(-22,-110),(z[-1][0],-110)]+z[::-1];lo=[(-22,40),(z[-1][0],40)]+z[::-1]
  z2=[q for q in z if 4<=q[0]<=530]
  gu=[(z2[0][0],y-A-4),(z2[-1][0],y-A-4)]+z2[::-1]
  gl=[(z2[0][0],y+A+4),(z2[-1][0],y+A+4)]+z2[::-1]
  d=f'<clipPath id="ju{s}"><polygon points="{pts(up)}"></polygon></clipPath><clipPath id="jl{s}"><polygon points="{pts(lo)}"></polygon></clipPath>'
  return wrap('jaws',f'{d}<g class="whole">{word}</g><g class="snack"><use href="#g-tab" transform="translate(500 -61) scale(1.05)"></use></g><g class="lo"><g class="half" clip-path="url(#jl{s})">{word}</g><polygon class="gum" points="{pts(gl)}"></polygon></g><g class="up"><g class="half" clip-path="url(#ju{s})">{word}</g><polygon class="gum" points="{pts(gu)}"></polygon></g>')
CSS='''
.wm{display:block;overflow:visible;height:auto}
.wm *{transform-box:view-box}
.crumbs,.cols>g,.gum,.snack,.full,.half{opacity:0}
.maw{transform:scaleY(0);transform-origin:437px -25px}
.fat{stroke:currentColor;stroke-linejoin:round;stroke-width:var(--w);transform:translateX(var(--dx))}
.snack{color:var(--accent)}
.play .crumbs{opacity:1}
.cr{opacity:0}
.play .c1{animation:on 1.7s steps(1) both}.play .c2{animation:on2 1.7s steps(1) both}.play .c3{animation:on3 1.7s steps(1) both}
@keyframes on{0%{opacity:0}7%,100%{opacity:1}}
@keyframes on2{0%{opacity:0}25%,100%{opacity:1}}
@keyframes on3{0%{opacity:0}43%,100%{opacity:1}}
.play .cols{animation:regrow 1.7s both}
@keyframes regrow{0%,72%{transform:none;animation-timing-function:cubic-bezier(.3,0,.2,1)}100%{transform:translateX(125px)}}
.play .jolt{animation:jolt 1.7s both}
@keyframes jolt{0%,6%{transform:none}9%{transform:translateX(-5px)}15%,24%{transform:none}27%{transform:translateX(-5px)}33%,42%{transform:none}45%{transform:translateX(-7px)}53%,100%{transform:none}}
.play .cr{animation:fall .62s cubic-bezier(.4,0,.9,.6) both}
.play .k1{animation-delay:.12s}.play .k2{animation-delay:.425s}.play .k3{animation-delay:.73s}
@keyframes fall{0%{opacity:0;transform:none}4%{opacity:1}25%{transform:translate(calc(var(--tx)*.5),-7px)}75%{opacity:1}100%{opacity:0;transform:translate(var(--tx),var(--ty))}}
.play .maw{animation:maw 1.9s both}
@keyframes maw{0%{transform:scaleY(0)}14%,24%{transform:scaleY(1)}33%{transform:scaleY(0)}40%{transform:scaleY(.45)}46%,68%{transform:scaleY(0)}72%{transform:scaleY(1)}84%,100%{transform:scaleY(0)}}
.play .full{animation:full 1.9s both}
@keyframes full{0%{opacity:0;transform:scale(.3)}5%{opacity:1}12%,78%{opacity:1;transform:none}88%,100%{opacity:0;transform:none}}
.full{transform-origin:437px -25px}
.play .n{animation:n 1.9s both;transform-origin:464px -25px}
@keyframes n{0%,14%{transform:none;opacity:1;animation-timing-function:cubic-bezier(.6,0,.9,.5)}30%{transform:translateX(-44px) scale(.55);opacity:1}31%,69%{transform:translateX(-44px) scale(.5);opacity:0}70%{transform:translateX(-38px) scale(.5);opacity:1;animation-timing-function:cubic-bezier(.1,.7,.3,1)}82%{transform:translateX(9px) scale(1.03)}91%{transform:translateX(-2px)}100%{transform:none;opacity:1}}
.o,.tt{transform-origin:437px 0}
.play .o{animation:o 1.9s both}
@keyframes o{0%{transform:none}14%,24%{transform:scale(1.12)}33%{transform:scale(1.2,1.02)}40%{transform:scale(1.14,1.14)}46%{transform:scale(1.34,1.16)}54%{transform:scale(1.26,1.28)}67%{transform:scale(1.32,1.22)}73%{transform:scale(1.05,1.12)}84%{transform:scale(.96,1.02)}100%{transform:none}}
.play .tt{animation:tt 1.9s both}
@keyframes tt{0%,33%{transform:none}46%,67%{transform:translateX(-5px) rotate(-2deg)}78%,100%{transform:none}}
.play .fat{animation:fat 1.15s both;animation-delay:var(--d)}
@keyframes fat{0%{stroke-width:0;transform:translateX(0)}18%{stroke-width:0;transform:translateX(0);animation-timing-function:cubic-bezier(.3,0,.3,1)}42%{stroke-width:calc(var(--w) + 5px);transform:translateX(var(--dx)) scaleY(1.16)}60%{stroke-width:calc(var(--w)*.8);transform:translateX(var(--dx)) scaleY(.94)}78%{stroke-width:calc(var(--w) + 2px);transform:translateX(var(--dx)) scaleY(1.03)}100%{stroke-width:var(--w);transform:translateX(var(--dx))}}
.up,.lo{transform-origin:0 -27px}
.play .up{animation:up 1.7s both}.play .lo{animation:lo 1.7s both}
@keyframes up{0%{transform:none}18%,38%{transform:rotate(-8deg)}46%{transform:rotate(.6deg)}50%{transform:none}60%{transform:rotate(-4deg)}67%{transform:rotate(.5deg)}71%{transform:none}80%{transform:rotate(-2.6deg)}88%,100%{transform:none}}
@keyframes lo{0%{transform:none}18%,38%{transform:rotate(5deg)}46%,50%{transform:none}60%{transform:rotate(3deg)}67%,71%{transform:none}80%{transform:rotate(1.8deg)}88%,100%{transform:none}}
.play .gum{animation:gum 1.7s steps(1) both}
@keyframes gum{0%{opacity:0}4%{opacity:1}43%{opacity:0}53%{opacity:1}64%{opacity:0}74%{opacity:1}84%,100%{opacity:0}}
.play .whole{animation:swap 1.7s steps(1) both}.play .half{animation:half 1.7s steps(1) both}
@keyframes swap{0%{opacity:1}1%{opacity:0}88%,100%{opacity:1}}
@keyframes half{0%{opacity:0}1%{opacity:1}88%,100%{opacity:0}}
.play .snack{animation:snack 1.7s both;transform-origin:530px -27px}
@keyframes snack{0%{opacity:0;transform:translateX(120px) rotate(14deg)}8%{opacity:1}16%{opacity:1;transform:translateX(60px) rotate(9deg);animation-timing-function:ease-in-out}37%{opacity:1;transform:translateX(-170px) scale(.7) rotate(-10deg)}45%,100%{opacity:0;transform:translateX(-215px) scale(.5) rotate(-10deg)}}
'''
K=dict(bite=bite,gulp=gulp,stuffed=stuffed,jaws=jaws)

W=[0,.6,1.6,4,5.5,7.5,8,8.5,9.5,10];dx=p=0
for i,w in enumerate(W):
  dx+=(w+p)/2*.92;p=w;CSS+=f'.f{i}{{--w:{w}px;--dx:{round(dx,1)}px;--d:{i*75}ms}}'
for i,(dy,tx) in enumerate([(-40,14),(-26,26),(-12,4),(-34,36),(-4,18)]):CSS+=f'.i{i}{{--tx:{tx}px;--ty:{30-dy//2}px}}'
