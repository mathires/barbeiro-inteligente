// Ponto de entrada da Edge Function "convidar-colaborador" (Deno). A logica esta em handler.ts.
// Publicada com verify_jwt = false: o proprio handler confere o token do dono no Auth
// (funciona com as chaves novas do Supabase, que nao sao JWT legado).
import { criarHandler } from './handler.ts'

Deno.serve(criarHandler({ env: Deno.env.toObject(), fetch }))
