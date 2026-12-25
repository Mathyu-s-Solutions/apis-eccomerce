import type { Metadata } from 'next';
import { assertAdmin } from '@/lib/admin';
import { reniecAdminConfigured } from '@/lib/reniec-admin';
import { PageHeader } from '@/components/admin/parts';
import { ReniecSearch } from '@/components/admin/reniec-search';
import { Alert } from '@/components/ui/primitives';

export const metadata: Metadata = { title: 'Personas (DNI)' };

export default async function AdminReniecPage() {
  await assertAdmin();
  const configured = reniecAdminConfigured();
  return (
    <div className="space-y-6">
      <PageHeader
        title="Personas (DNI)"
        description="Busca a alguien por nombre o apellido —aunque te equivoques en una letra o no lo escribas completo— o consulta un DNI para ver todos sus datos del padrón RENIEC. Es información personal: úsala con cuidado. Este apartado es solo para ti."
      />
      {!configured && (
        <Alert tone="error">La consulta no está configurada en este entorno (faltan API_URL o PORTAL_API_SECRET).</Alert>
      )}
      <ReniecSearch />
    </div>
  );
}
