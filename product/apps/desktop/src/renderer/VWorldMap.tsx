import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { LocateFixed, Minus, Plus } from 'lucide-react';

export type BannerSpot={spot_id:string;name:string;latitude:number;longitude:number;rank?:string|null;sigungu:string;address?:string;faces?:number;price_krw?:number;reason?:string;roadview_url?:string};
const KEY=import.meta.env.VITE_VWORLD_KEY??'A51F11C2-8E6B-322E-8B0B-703C5A465808';
const lngToTile=(lng:number,z:number)=>(lng+180)/360*2**z;
const latToTile=(lat:number,z:number)=>{const r=lat*Math.PI/180;return(1-Math.log(Math.tan(r)+1/Math.cos(r))/Math.PI)/2*2**z};
const tileToLng=(x:number,z:number)=>x/2**z*360-180;
const tileToLat=(y:number,z:number)=>{const n=Math.PI-2*Math.PI*y/2**z;return 180/Math.PI*Math.atan(.5*(Math.exp(n)-Math.exp(-n)))};

export function VWorldMap({spots,selected,onSelect}:{spots:BannerSpot[];selected?:string|null;onSelect:(spot:BannerSpot)=>void}){
  const first=spots[0];const initial={lat:first?.latitude??37.5006,lng:first?.longitude??126.8781};
  const[center,setCenter]=useState(initial);const[zoom,setZoom]=useState(15);const[layer,setLayer]=useState<'Base'|'Satellite'>('Base');const[size,setSize]=useState({width:900,height:470});const root=useRef<HTMLDivElement>(null);const drag=useRef<{x:number;y:number;cx:number;cy:number}|null>(null);
  useEffect(()=>{if(!root.current)return;const observer=new ResizeObserver(([entry])=>{if(entry)setSize({width:entry.contentRect.width,height:entry.contentRect.height})});observer.observe(root.current);return()=>observer.disconnect()},[]);
  useEffect(()=>{if(first)setCenter({lat:first.latitude,lng:first.longitude})},[first?.spot_id]);
  const geometry=useMemo(()=>{const cx=lngToTile(center.lng,zoom),cy=latToTile(center.lat,zoom),ox=size.width/2-cx*256,oy=size.height/2-cy*256,max=2**zoom;const tiles=[] as Array<{key:string;src:string;left:number;top:number}>;
    for(let x=Math.floor(-ox/256);x<=Math.floor((size.width-ox)/256);x++)for(let y=Math.floor(-oy/256);y<=Math.floor((size.height-oy)/256);y++){if(y<0||y>=max)continue;const wx=((x%max)+max)%max;const extension=layer==='Base'?'png':'jpeg';tiles.push({key:`${x}-${y}`,src:`https://api.vworld.kr/req/wmts/1.0.0/${encodeURIComponent(KEY)}/${layer}/${zoom}/${y}/${wx}.${extension}`,left:ox+x*256,top:oy+y*256});}
    const project=(spot:BannerSpot)=>({x:ox+lngToTile(spot.longitude,zoom)*256,y:oy+latToTile(spot.latitude,zoom)*256});return{tiles,project,cx,cy}},[center,zoom,size,layer]);
  const move=(event:MouseEvent)=>{if(!drag.current)return;const dx=event.clientX-drag.current.x,dy=event.clientY-drag.current.y;setCenter({lng:tileToLng(drag.current.cx-dx/256,zoom),lat:tileToLat(drag.current.cy-dy/256,zoom)})};
  return <div className="vworld-map" ref={root} onMouseDown={event=>{drag.current={x:event.clientX,y:event.clientY,cx:lngToTile(center.lng,zoom),cy:latToTile(center.lat,zoom)}}} onMouseMove={move} onMouseUp={()=>drag.current=null} onMouseLeave={()=>drag.current=null}>
    <div className="vworld-tiles">{geometry.tiles.map(tile=><img key={tile.key} src={tile.src} style={{left:tile.left,top:tile.top}} draggable={false}/>)}</div>
    <div className="map-pins">{spots.map((spot,index)=>{const point=geometry.project(spot);if(point.x<-40||point.x>size.width+40||point.y<-50||point.y>size.height+50)return null;return <button key={spot.spot_id} className={`map-pin ${selected===spot.spot_id?'selected':''} ${index<3?'ranked':''}`} style={{left:point.x,top:point.y}} onMouseDown={event=>event.stopPropagation()} onClick={()=>onSelect(spot)} aria-label={`${spot.rank??''} ${spot.name}`}><b>{index<3?index+1:''}</b><span>{spot.name}</span></button>})}</div>
    <div className="map-controls"><button className="map-layer-toggle" onClick={()=>setLayer(value=>value==='Base'?'Satellite':'Base')}>{layer==='Base'?'위성':'일반'}</button><button onClick={()=>setZoom(value=>Math.min(19,value+1))} aria-label="지도 확대"><Plus/></button><button onClick={()=>setZoom(value=>Math.max(7,value-1))} aria-label="지도 축소"><Minus/></button><button onClick={()=>setCenter(initial)} aria-label="추천 위치로 이동"><LocateFixed/></button></div>
    <div className="map-attribution">© 국토교통부 브이월드 · 공공데이터포털</div>
  </div>;
}
