# SUNAT API – Postman collection (Peru e-invoicing, multi-RUC)

Issue Peruvian **boletas and facturas** from one account for **several companies (RUC)** by switching a single header. This collection runs end-to-end against the **SUNAT beta environment**, where calls are not charged.

> **Unofficial API** by Mathyu's Solutions. Not affiliated with SUNAT or the Peruvian government, and not an OSE or PSE.
> Docs: <https://sunat.mathyusolutions.com/docs?utm_source=github&utm_medium=readme&utm_campaign=partners-multi-ruc> · Pricing: <https://sunat.mathyusolutions.com/pricing?utm_source=github&utm_medium=readme&utm_campaign=partners-multi-ruc>

## What's inside

| Folder | Requests |
|---|---|
| 1. Companies | `POST /v1/sunat/companies` (×2, beta), `GET /v1/sunat/companies` |
| 2. Switch issuer | Helpers that set `{{ruc}}`, sent as the `x-ruc` header |
| 3. Issue documents | `POST /v1/sunat/documents`: boleta and factura |
| 4. Follow-up | `POST /v1/sunat/status`, `GET /v1/sunat/documents`, `POST /v1/sunat/voided` |
| 5. Cleanup | `DELETE /v1/sunat/companies/{ruc}` (×2) |

## Quickstart

1. Create a free account and an API key at <https://sunat.mathyusolutions.com>.
2. Download [`mathyu-sunat-multi-ruc.postman_collection.json`](mathyu-sunat-multi-ruc.postman_collection.json) and import it into Postman (**Import → File**).
3. Set the collection variables:
   - `api_key`: your key (replace `TU_API_KEY`; keep it in *Current value* so it isn't shared when you export or share the collection).
   - `base_url`: `https://mathyu-apis-vzuxpxsama-rj.a.run.app` (default).
   - `ruc`: the active issuer. Defaults to `20000000001`.
4. Run the folders in order (1 → 5), or use the Collection Runner.

Each issue response includes `estado`, `hash` and links to the signed **XML**, the SUNAT **CDR** and the **PDF** (`ticket` and `a4`). The links are also printed in the Postman Console.

### Run it from the command line

```bash
npx newman run postman/mathyu-sunat-multi-ruc.postman_collection.json \
  --env-var "api_key=TU_API_KEY"
```

## Multi-RUC in one header

```bash
curl -X POST "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/sunat/documents" \
  -H "x-api-key: TU_API_KEY" \
  -H "x-ruc: 20000000010" \
  -H "content-type: application/json" \
  -d '{"documento":"boleta","serie":"B001","cliente_tipo_de_documento":"1","cliente_numero_de_documento":"12345678","cliente_denominacion":"CLIENTE DE PRUEBA","items":[{"descripcion":"Polo","cantidad":"2","valor_unitario":"42.372881"}],"total":"100.00"}'
```

`x-ruc` is required only when your account has more than one company.

## Notes

- All RUCs, DNIs and names in this collection are **fictitious**: `20000000001`, `20000000010` and `20000000028` pass the RUC check digit but belong to no real company.
- Companies registered without SUNAT credentials stay in **beta**. Going to production needs the company's SOL user and digital certificate (see the docs).
- Errors are JSON with `message`: `401` invalid key, `403` key for another API, `429` plan quota used up.
- The `status` and `voided` request bodies follow the API's request schema; they will also be added to the public docs page.

Questions: contact@mathyusolutions.com
