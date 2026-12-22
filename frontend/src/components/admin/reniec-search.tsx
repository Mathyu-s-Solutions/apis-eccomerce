'use client';

import { useCallback, useState } from 'react';
import { IdCard, Loader2, Search, User } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, Input } from '@/components/ui/primitives';
import { Empty } from './parts';
import { ageFromDdmmyyyy, fieldValue, sexoLabel } from '@/lib/reniec-fields';

interface Match {
  dni: string;
  nombre: string;
  score: number;
}

interface Ubigeo {
  departamento: string;
  provincia: string;
  distrito: string;
}

interface Sunat {
  ruc: string;
  razon_social: string;
  estado: string;
  condicion: string;
  direccion_fiscal: string | null;
  departamento: string | null;
  provincia: string | null;
  distrito: string | null;
}

interface Detail {
  dni: string;
  configured: boolean;
  found: boolean;
  nombre: string | null;
  fields: string[];
  lugarNacimiento: Ubigeo | null;
  ruc: string;
  sunat: Sunat | null;
}

type Mode = 'name' | 'dni';

async function askJson(url: string): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

const scorePct = (score: number) => `${Math.round(score * 100)}%`;

export function ReniecSearch() {
  const [mode, setMode] = useState<Mode>('name');

  // Búsqueda por nombre.
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<Match[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  // Consulta por DNI.
  const [dniInput, setDniInput] = useState('');
  const [loadingDni, setLoadingDni] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [dniError, setDniError] = useState<string | null>(null);

  const runSearch = useCallback(async () => {
    const q = query.trim();
    if (q.length < 2) {
      setSearchError('Escribe al menos dos letras.');
      return;
    }
    setSearching(true);
    setSearchError(null);
    setResults(null);
    try {
      const { ok, data } = await askJson(`/api/admin/reniec?q=${encodeURIComponent(q)}`);
      if (!ok) {
        setSearchError((data.message as string) || 'No se pudo buscar.');
        return;
      }
      setResults((data.results as Match[]) ?? []);
    } catch {
      setSearchError('No se pudo buscar. Inténtalo de nuevo.');
    } finally {
      setSearching(false);
    }
  }, [query]);

  const lookupDni = useCallback(async (value: string) => {
    const dni = value.trim().replace(/\D/g, '');
    if (dni.length < 1 || dni.length > 8) {
      setDniError('El DNI tiene 8 dígitos.');
      return;
    }
    setLoadingDni(true);
    setDniError(null);
    setDetail(null);
    try {
      const { ok, data } = await askJson(`/api/admin/reniec?dni=${encodeURIComponent(dni)}`);
      if (!ok) {
        setDniError((data.message as string) || 'No se pudo consultar.');
        return;
      }
      const d = data as unknown as Detail;
      if (!d.found) {
        setDniError(`No hay nadie con el DNI ${d.dni} en el padrón.`);
        return;
      }
      setDetail(d);
    } catch {
      setDniError('No se pudo consultar. Inténtalo de nuevo.');
    } finally {
      setLoadingDni(false);
    }
  }, []);

  const openDni = useCallback(
    (dni: string) => {
      setMode('dni');
      setDniInput(dni);
      void lookupDni(dni);
    },
    [lookupDni],
  );

  return (
    <div className="space-y-5">
      {/* Pestañas */}
      <div role="tablist" aria-label="Modo de búsqueda" className="inline-flex gap-1 rounded-xl border border-[var(--border)] p-1">
        {([
          { value: 'name', label: 'Por nombre', icon: User },
          { value: 'dni', label: 'Por DNI', icon: IdCard },
        ] as const).map((t) => (
          <button
            key={t.value}
            role="tab"
            aria-selected={mode === t.value}
            onClick={() => setMode(t.value)}
            className={cn(
              'flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium',
              mode === t.value ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--foreground)]',
            )}
          >
            <t.icon size={15} />
            {t.label}
          </button>
        ))}
      </div>

      {mode === 'name' ? (
        <div className="space-y-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch();
            }}
            className="flex flex-col gap-2 sm:flex-row"
          >
            <div className="relative flex-1">
              <Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Nombre y/o apellido (p. ej. perez garcia juan)"
                aria-label="Buscar por nombre o apellido"
                className="pl-10"
                autoFocus
              />
            </div>
            <Button type="submit" disabled={searching} className="shrink-0">
              {searching ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />}
              Buscar
            </Button>
          </form>

          {searchError && <Alert tone="error">{searchError}</Alert>}

          {searching && (
            <p className="flex items-center gap-2 text-sm text-[var(--muted)]">
              <Loader2 size={15} className="animate-spin" />
              Buscando en el padrón… puede tardar unos segundos.
            </p>
          )}

          {results && !searching && (
            <Card className="divide-y divide-[var(--border)] overflow-hidden">
              {results.length === 0 ? (
                <Empty>Nadie se parece a “{query.trim()}”. Prueba con otro nombre o apellido.</Empty>
              ) : (
                results.map((r) => (
                  <button
                    key={r.dni}
                    onClick={() => openDni(r.dni)}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-[var(--surface)] sm:px-5"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                      <User size={16} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{r.nombre}</span>
                      <span className="block text-xs text-[var(--muted)]">DNI {r.dni}</span>
                    </span>
                    <Badge tone={r.score >= 0.95 ? 'success' : 'neutral'}>{scorePct(r.score)}</Badge>
                  </button>
                ))
              )}
            </Card>
          )}
          {results && results.length > 0 && !searching && (
            <p className="text-xs text-[var(--muted)]">
              {results.length} coincidencia{results.length === 1 ? '' : 's'}. Toca una para ver todos sus datos.
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void lookupDni(dniInput);
            }}
            className="flex flex-col gap-2 sm:flex-row"
          >
            <div className="relative flex-1 sm:max-w-xs">
              <IdCard size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
              <Input
                value={dniInput}
                onChange={(e) => setDniInput(e.target.value.replace(/\D/g, '').slice(0, 8))}
                placeholder="Número de DNI"
                inputMode="numeric"
                aria-label="Consultar por DNI"
                className="pl-10"
              />
            </div>
            <Button type="submit" disabled={loadingDni} className="shrink-0">
              {loadingDni ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />}
              Consultar
            </Button>
          </form>

          {dniError && <Alert tone="error">{dniError}</Alert>}
          {loadingDni && (
            <p className="flex items-center gap-2 text-sm text-[var(--muted)]">
              <Loader2 size={15} className="animate-spin" /> Consultando…
            </p>
          )}
          {detail && !loadingDni && <DetailView detail={detail} />}
        </div>
      )}
    </div>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  if (value === null || value === undefined || value === '') return null;
  return (
    <div className="min-w-0">
      <dt className="text-xs text-[var(--muted)]">{label}</dt>
      <dd className="truncate font-medium" title={typeof value === 'string' ? value : undefined}>{value}</dd>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="bg-white p-5">
      <h3 className="mb-3 text-sm font-semibold text-[var(--muted)]">{title}</h3>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">{children}</dl>
    </Card>
  );
}

function DetailView({ detail }: { detail: Detail }) {
  const f = detail.fields;
  const get = (key: Parameters<typeof fieldValue>[1]) => fieldValue(f, key);
  const hasAllFields = f.length >= 16;

  const nac = get('fecha_nac');
  const age = ageFromDdmmyyyy(nac);
  const lugarNac = detail.lugarNacimiento
    ? [detail.lugarNacimiento.departamento, detail.lugarNacimiento.provincia, detail.lugarNacimiento.distrito].filter(Boolean).join(' / ')
    : get('ubigeo_nac');

  return (
    <div className="space-y-4">
      <Card className="bg-white p-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <h2 className="text-xl font-bold tracking-tight">{detail.nombre ?? '—'}</h2>
          <Badge tone="accent">DNI {detail.dni}</Badge>
          <Badge>RUC {detail.ruc}</Badge>
          {detail.sunat && <Badge tone="success">Con RUC en SUNAT</Badge>}
        </div>
      </Card>

      {!hasAllFields && (
        <Alert tone="info">
          Este servidor todavía tiene el índice reducido (solo DNI + nombre). Cuando subas el padrón completo, aquí
          aparecerán nacimiento, sexo, dirección, padres y lo demás.
        </Alert>
      )}

      {hasAllFields && (
        <>
          <Section title="Identidad">
            <Field label="Apellido paterno" value={get('ap_pat')} />
            <Field label="Apellido materno" value={get('ap_mat')} />
            <Field label="Nombres" value={get('nombres')} />
            <Field label="Sexo" value={sexoLabel(get('sexo'))} />
            <Field label="Fecha de nacimiento" value={age !== null ? `${nac} (${age} años)` : nac} />
            <Field label="Estado civil" value={get('est_civil')} />
          </Section>

          <Section title="Domicilio">
            <Field label="Dirección" value={get('direccion')} />
            <Field label="Lugar" value={get('ubigeo_dir')} />
          </Section>

          <Section title="Familia">
            <Field label="Madre" value={get('madre')} />
            <Field label="Padre" value={get('padre')} />
          </Section>

          <Section title="Nacimiento y documento">
            <Field label="Lugar de nacimiento" value={lugarNac} />
            <Field label="Fecha de inscripción" value={get('fch_inscripcion')} />
            <Field label="Fecha de emisión" value={get('fch_emision')} />
            <Field label="Caducidad del DNI" value={get('fch_caducidad')} />
            <Field label="Dígito verificador RUC" value={get('dig_ruc')} />
          </Section>
        </>
      )}

      {detail.sunat && (
        <Section title="SUNAT (tiene RUC)">
          <Field label="RUC" value={detail.sunat.ruc} />
          <Field label="Razón social" value={detail.sunat.razon_social} />
          <Field label="Estado" value={detail.sunat.estado} />
          <Field label="Condición" value={detail.sunat.condicion} />
          <Field label="Dirección fiscal" value={detail.sunat.direccion_fiscal} />
        </Section>
      )}

      {hasAllFields && (
        <details className="rounded-2xl border border-[var(--border)] bg-white p-5">
          <summary className="cursor-pointer text-sm font-semibold text-[var(--muted)]">Datos crudos del padrón</summary>
          <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
            {f.map((value, i) => (
              <div key={i} className="flex justify-between gap-3 text-xs">
                <span className="text-[var(--muted)]">#{i}</span>
                <span className="truncate font-mono">{value || '—'}</span>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}
