// Ponto de entrada da Edge Function "whatsapp-webhook" (Deno). A logica esta em handler.js.
// Publicada SEM verificacao de JWT (verify_jwt = false): quem chama e a Meta, e a protecao e a
// assinatura X-Hub-Signature-256 conferida com o META_APP_SECRET.
import { criarHandler } from './handler.js'

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined

const aoFundo = (p: Promise<unknown>) => {
  if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime) EdgeRuntime.waitUntil(p)
  return p
}

Deno.serve(criarHandler({ env: Deno.env.toObject(), fetch, aoFundo }))
