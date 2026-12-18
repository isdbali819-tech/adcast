import { PLANS } from '../../shared/plans'

const quotas = Object.entries(PLANS).map(([id, rules]) => `WHEN '${id}' THEN ${rules.maxStorage}`)
export const storagePlanLimit = `CASE WHEN t.plan_expires_at IS NOT NULL AND t.plan_expires_at<=?
  THEN 0 ELSE CASE t.plan ${quotas.join(' ')} ELSE 0 END END`
export const tenantStorageLimit = `(SELECT (COALESCE(l.limit_bytes,0)+(${storagePlanLimit}))
  FROM tenants t LEFT JOIN tenant_storage_limits l ON l.tenant_id=t.id WHERE t.id=?)`
export const storageUsage = '(SELECT COALESCE(SUM(size),0) FROM media WHERE tenant_id=?)'
