import { createClient } from '@supabase/supabase-js'
// Primeiro: guarda o retorno do link de redefinicao de senha antes de o Supabase limpar o endereco
import './retornoAuth.js'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

export const configurado = Boolean(url && key)

// Somente a chave PUBLICA fica no front-end. A seguranca real vem do RLS no banco.
export const supabase = configurado ? createClient(url, key) : null
