import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it } from 'vitest'
import { PlatformTenants, PlatformTenant } from '../src/web/pages/PlatformTenants'
import { PlatformAttention, PlatformActivity } from '../src/web/pages/PlatformOperations'
import { PlatformStorage } from '../src/web/pages/PlatformStorage'
import { PaymentOrders } from '../src/web/pages/Payments'
const tenant = { id: 'demo', name: 'Fixture tenant', ownerEmail: 'demo@example.test', plan: 'pro', planExpiresAt: null, overrideBytes: null, planBytes: 1024, screens: 1, managedDrive: null, usedBytes: 512 }
const storage = { logicalBytes: 512, r2Bytes: 512, driveBytes: 0, backupBytes: 0 }
const order = { id: 'order-demo', tenantName: tenant.name, plan: 'pro', amount: 99000, months: 1, status:'paid', provider:'midtrans', claimedAt:null, createdAt:1700000000000 }
function fixtures() {
 const q = new QueryClient()
 q.setQueryData(['platform-portal','tenants','',0], {items:[tenant],hasMore:false})
 q.setQueryData(['platform-portal','tenant','demo'], {tenant,screens:[],payments:[order],audit:[],storage})
 q.setQueryData(['platform-portal','media-storage','/api/platform/portal/tenants/demo/media-storage',0], {items:[{id:'f',title:'Fixture media',size:512,source:'r2',hasR2:1,hasDrive:0}],hasMore:false})
 q.setQueryData(['platform-portal','attention',0], {tenants:[{id:tenant.id,name:tenant.name,usedBytes:1024,limitBytes:1024}],hasMore:false,drives:1,payments:1})
 q.setQueryData(['platform-portal','activity',0], {items:[{id:'e',tenantId:tenant.id,tenant:tenant.name,actor:'Fixture admin',action:'billing.paid',createdAt:1700000000000}],hasMore:false})
 q.setQueryData(['platform-portal','storage','accounts'], [])
 q.setQueryData(['platform-portal','storage','quota-summary'], {tenants:1,allocatedBytes:1024,usedBytes:512})
 q.setQueryData(['payment-orders','/api/platform/portal/orders',undefined], [order])
 return q
}
function render(element: ReactElement, path: string, pattern=path) {
 return renderToStaticMarkup(h(QueryClientProvider,{client:fixtures()},h(MemoryRouter,{initialEntries:[path]},h(Routes,null,h(Route,{path:pattern,element})))))
}
const cases = [
 ['tenant list',h(PlatformTenants),'/admin/tenant','Fixture tenant'],
 ['tenant detail',h(PlatformTenant),'/admin/tenant/demo','Fixture media','/admin/tenant/:tenantId'],
 ['attention',h(PlatformAttention),'/admin/perlu-perhatian','Fixture tenant'],
 ['activity',h(PlatformActivity),'/admin/aktivitas','Fixture admin'],
 ['storage',h(PlatformStorage,{storage}),'/admin/penyimpanan','Storage Manager'],
 ['payments',h(PaymentOrders,{endpoint:'/api/platform/portal/orders'}),'/admin/pembayaran','Lunas'],
] as const
for(const [label,element,path,expected,pattern] of cases) it('renders '+label+' with seeded response',()=>{
 const html = render(element,path,pattern)
 expect(html).toContain('castora-page-header')
 expect(html).toContain(expected)
 expect(html).not.toContain('Gagal memuat data')
 expect(html).not.toContain('role="status">Memuat')
})
