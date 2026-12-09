import { pageMetadata } from '@/lib/route-meta'
export const dynamicParams=false
export async function generateMetadata({params}:{params:Promise<{slug:string}>}){return pageMetadata('sv','services',(await params).slug)}
import { serviceSlugs } from '@/lib/commercial'
export { default } from '../../../page'
export function generateStaticParams(){ return serviceSlugs.map(slug=>({slug})) }
