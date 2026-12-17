import { useRef, useState } from 'react';
import { createProduct, getAdminProducts, updateProduct } from '../../../api/products';
import { createProductCategory, getAdminProductCategories } from '../../../api/productCategories';
import { hasPermission } from '../../../utils/authStorage';
import { mercedesCatalogSkus } from './mercedesCatalogSkus';
import type { AdminProduct } from '../../../types/product';

type Variant = {sku:string; name:string; price:number; attributes:Record<string,string|number|null>; model_id:number|null; year_from:number|null; year_to:number|null; notes:string; source:string};
type Entry = {sku:string; name:string; description:string; variants:Variant[]; camera:boolean};
type Manifest = {lot:string; products:Entry[]};
type Result = {sku:string; id?:number; url?:string; variants?:{sku:string|null; id:number; price:number}[]; error?:string};

export function parseMercedesManifest(raw:string):Manifest {
  const value = JSON.parse(raw) as Manifest;
  if (value?.lot !== 'MB79-2026-12-17' || !Array.isArray(value.products) || value.products.length !== mercedesCatalogSkus.size) throw new Error('El archivo no corresponde al lote Mercedes revisado.');
  const products = new Set<string>(), variants = new Set<string>();
  for (const p of value.products) {
    if (!mercedesCatalogSkus.has(p.sku) || products.has(p.sku) || typeof p.name !== 'string' || !p.name.trim() || p.name.length>180 || typeof p.description !== 'string' || p.description.length>20000 || typeof p.camera !== 'boolean' || !Array.isArray(p.variants) || !p.variants.length) throw new Error('Producto inválido o duplicado en el lote.');
    products.add(p.sku);
    for (const v of p.variants) {
      if (!/^MB79-(?:\d{2}-\d{2}-\d|CAM-\d{2})$/.test(v.sku) || variants.has(v.sku) || typeof v.name !== 'string' || !v.name.trim() || v.name.length>180 || !Number.isSafeInteger(v.price) || v.price<=0 || !v.attributes || typeof v.attributes !== 'object' || Array.isArray(v.attributes) || Object.keys(v.attributes).some(k=>!['sistema','version_sistema_pantalla','pantalla_pulgadas','ram_gb','almacenamiento_gb','origen_excel'].includes(k)) || Object.values(v.attributes).some(x=>x!==null && typeof x!=='string' && (typeof x!=='number' || !Number.isFinite(x))) || ![null,5,6].includes(v.model_id) || typeof v.notes!=='string' || typeof v.source!=='string') throw new Error('Variante inválida, precio inválido o SKU duplicado.');
      for (const y of [v.year_from,v.year_to]) if (y!==null && (!Number.isInteger(y) || y<1900 || y>2100)) throw new Error('Año inválido.');
      if (v.year_from!==null && v.year_to!==null && v.year_from>v.year_to) throw new Error('Rango de años inválido.');
      variants.add(v.sku);
    }
  }
  if (variants.size!==91) throw new Error('El lote debe contener exactamente 91 referencias.');
  return value;
}

export function assertExistingMercedes(entry:Entry, existing?:AdminProduct) {
  if (!existing) return;
  if (existing.sku!==entry.sku || !mercedesCatalogSkus.has(existing.sku)) throw new Error('El artículo existente no pertenece a este lote.');
  const expected=new Set(entry.variants.map(v=>v.sku));
  if (!Array.isArray(existing.variants) || existing.variants.some(v=>!v.sku || !expected.has(v.sku))) throw new Error('El artículo contiene variantes ajenas o incompletas; se conserva sin cambios.');
}

async function pendingPhoto():Promise<Blob> {
  const canvas=document.createElement('canvas'); canvas.width=1200; canvas.height=900;
  const ctx=canvas.getContext('2d'); if(!ctx) throw new Error('No se pudo preparar la imagen pendiente.');
  ctx.fillStyle='#111820'; ctx.fillRect(0,0,1200,900); ctx.textAlign='center';
  ctx.fillStyle='#e3bc73'; ctx.font='bold 52px Arial'; ctx.fillText('FOTOGRAFÍA PENDIENTE',600,420);
  ctx.fillStyle='#e6e9ed'; ctx.font='30px Arial'; ctx.fillText('Catálogo Mercedes-Benz',600,485);
  ctx.font='24px Arial'; ctx.fillText('Consulta la configuración y su precio',600,540);
  return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('No se pudo generar el PNG.')),'image/png'));
}

export function MercedesCatalogImport({onImported}:{onImported:()=>Promise<void>}) {
  const [manifest,setManifest]=useState<Manifest|null>(null), [error,setError]=useState(''), [busy,setBusy]=useState(false), [results,setResults]=useState<Result[]>([]);
  const running=useRef(false);
  if(!hasPermission('products.create') || !hasPermission('products.update')) return null;
  const run=async()=>{
    if(!manifest || running.current) return;
    running.current=true; setBusy(true); setError(''); setResults([]);
    const done:Result[]=[];
    try {
      const image=await pendingPhoto();
      const categories=await getAdminProductCategories();
      let category=categories.find(c=>c.slug==='multimedia-mercedes-benz');
      if(!category) category=await createProductCategory({name:'Multimedia Mercedes-Benz',description:'Catálogo de pantallas, módulos y cámaras Mercedes-Benz para consulta. Compatibilidad y disponibilidad por confirmar.',is_active:true,requires_oem_compatibility:false,fields:[{name:'RAM GB',type:'number',scope:'variant',is_required:false,is_active:true,is_filterable:false,options:null,filter_label:null,filter_unit:'GB',sort_order:1},{name:'Almacenamiento GB',type:'number',scope:'variant',is_required:false,is_active:true,is_filterable:false,options:null,filter_label:null,filter_unit:'GB',sort_order:2}]});
      if(!category.is_active || category.requires_oem_compatibility || !['ram_gb','almacenamiento_gb'].every(k=>category!.fields.some(f=>f.field_key===k && f.type==='number' && f.scope==='variant' && f.is_active && !f.is_required))) throw new Error('La categoría requiere una revisión de sus campos; no se modifica su definición existente.');
      for(const entry of manifest.products) {
        try {
          const matches=(await getAdminProducts({search:entry.sku})).filter(p=>p.sku===entry.sku);
          if(matches.length>1) throw new Error('SKU duplicado en CRM; no se escribe.');
          const existing=matches[0]; assertExistingMercedes(entry,existing);
          const form=new FormData();
          const compat={vehicle_brand_id:2,vehicle_model_id:entry.variants[0].model_id,vehicle_version_id:null,notes:'Vehículos y años indicados en cada variante. La relación no certifica instalación ni identifica el sistema OEM.'};
          const fields={name:entry.name,sku:entry.sku,description:entry.description,category_id:category.id,compatibility_type:'vehicle_specific',price:Math.min(...entry.variants.map(v=>v.price)),pricing_mode:'manual',requires_shipping:1,is_active:1,is_visible:1,is_featured:0,vehicle_compatibilities:[compat],technical_specs:{},variants:entry.variants.map((v,index)=>({id:existing?.variants?.find(old=>old.sku===v.sku)?.id,name:v.name,sku:v.sku,price:v.price,pricing_mode:'manual',attributes:v.attributes,specs:Object.fromEntries(['ram_gb','almacenamiento_gb'].filter(k=>v.attributes[k]!=null).map(k=>[k,v.attributes[k]])),is_default:index===0,is_active:true,is_visible:true,sort_order:index,compatibility_type:'vehicle_specific',vehicle_compatibilities:[{...compat,vehicle_model_id:v.model_id,vehicle_multimedia_system_id:null,year_from:v.year_from,year_to:v.year_to,notes:v.notes}]}))};
          for(const [key,value] of Object.entries(fields)) form.append(key,typeof value==='object'?JSON.stringify(value):String(value));
          if(!existing?.main_image) form.append('image',image,'fotografia-pendiente.png');
          const saved=existing?await updateProduct(existing.id,form):await createProduct(form);
          const savedVariants=saved.variants??[];
          if(!saved.is_visible || !saved.is_active || savedVariants.length!==entry.variants.length || entry.variants.some(v=>!savedVariants.some(s=>s.sku===v.sku && s.price===v.price))) throw new Error('La respuesta guardada requiere revisión; consulta el artículo antes de reintentar.');
          done.push({sku:entry.sku,id:saved.id,url:`https://upgradecolombia.com/tienda/${saved.slug}`,variants:savedVariants.map(v=>({sku:v.sku,id:v.id,price:v.price}))});
        } catch(e) {
          done.push({sku:entry.sku,error:e instanceof Error?e.message:'Error desconocido'});
          setResults([...done]);
          break; // Stop on first failure; retry always rechecks each exact SKU.
        }
        setResults([...done]);
      }
      await onImported();
    } catch(e) {setError(e instanceof Error?e.message:'No se pudo importar.');}
    finally {running.current=false;setBusy(false);}
  };
  return <details className="store-products-panel"><summary>Importar catálogo Mercedes-Benz para consulta</summary>
    <p>Publica el lote revisado con fotografía pendiente y conserva las existencias. La compra online de estas referencias permanece deshabilitada.</p>
    <label>Archivo del lote Mercedes <input type="file" accept=".json,application/json" disabled={busy} onChange={async e=>{setError('');setManifest(null);setResults([]);try{const f=e.target.files?.[0];if(!f)return;if(f.size>1048576)throw new Error('Archivo demasiado grande.');setManifest(parseMercedesManifest(await f.text()));}catch(err){setError(err instanceof Error?err.message:'Archivo inválido.');}}}/></label>
    <label>Contenido del lote Mercedes (alternativa al archivo)<textarea rows={3} disabled={busy} style={{width:'100%'}} onChange={e=>{setError('');setManifest(null);setResults([]);try{if(!e.target.value.trim())return;if(e.target.value.length>1048576)throw new Error('Contenido demasiado grande.');setManifest(parseMercedesManifest(e.target.value));}catch(err){setError(err instanceof Error?err.message:'Contenido inválido.');}}}/></label>
    {manifest?<><p>{manifest.products.length} productos · 91 referencias. Se actualizan únicamente SKU de este lote.</p><button type="button" disabled={busy} onClick={()=>void run()}>{busy?'Cargando catálogo…':'Cargar catálogo Mercedes'}</button></>:null}
    {error?<p role="alert">{error}</p>:null}
    {results.length?<><p role="status">{results.filter(r=>!r.error).length} productos guardados; {results.filter(r=>r.error).length} errores.</p><textarea readOnly aria-label="Resultado de importación Mercedes" rows={10} style={{width:'100%'}} value={JSON.stringify(results,null,2)}/></>:null}
  </details>;
}
