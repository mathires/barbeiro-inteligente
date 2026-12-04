-- =====================================================================
-- Atendimento por IA no WhatsApp (Edge Function "whatsapp-webhook")
-- =====================================================================
-- Papel: o robo responde os clientes da barbearia no WhatsApp (duvidas, agendar,
-- remarcar, cancelar) e passa a conversa para o dono quando precisa.
--
-- Decisoes:
--  1. O robo grava agendamentos pelas MESMAS funcoes da pagina publica (publico_agendar /
--     publico_cancelar). Regras de horario, limite por telefone e choque de horario ficam
--     num lugar so. Consequencia: a barbearia precisa estar com o agendamento online LIGADO.
--  2. O telefone usado nas ferramentas e SEMPRE o numero de quem mandou a mensagem no
--     WhatsApp (nunca um numero digitado). Ninguem mexe no agendamento de outra pessoa.
--  3. Tudo aqui so e gravado pela Edge Function (service_role). O dono LE as conversas e
--     pode devolver a conversa ao robo; nao edita o numero do WhatsApp (wa_phone_number_id),
--     que e configurado pelo administrador para nenhuma barbearia "sequestrar" o numero de outra.
--  4. LGPD: mensagens guardadas por 90 dias (limpar_mensagens_whatsapp), so para dar
--     contexto ao robo e auditoria.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Configuracao por barbearia
-- ---------------------------------------------------------------------
create table public.atendimento_ia (
  barbearia_id       uuid primary key references public.barbearias (id) on delete cascade,
  ativo              boolean not null default false,
  wa_phone_number_id text unique,      -- "Phone number ID" da Meta (Cloud API)
  nome_atendente     text not null default 'assistente virtual'
                     check (char_length(nome_atendente) between 2 and 40),
  informacoes        text check (char_length(informacoes) <= 2000), -- pagamento, estacionamento, etc.
  pausa_humano_min   integer not null default 180 check (pausa_humano_min between 15 and 1440),
  criado_em          timestamptz not null default now(),
  atualizado_em      timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Conversas e mensagens
-- ---------------------------------------------------------------------
create table public.conversas_whatsapp (
  id                 uuid primary key default gen_random_uuid(),
  barbearia_id       uuid not null references public.barbearias (id) on delete cascade,
  wa_id              text not null,    -- identificador do cliente no WhatsApp (usado para responder)
  telefone           text,             -- 11 digitos (DDD + 9...), para casar com clientes; null se nao for celular BR
  nome_perfil        text,
  humano_ate         timestamptz,      -- robo fica calado ate esse instante
  motivo_humano      text,
  ultima_mensagem_em timestamptz not null default now(),
  criado_em          timestamptz not null default now(),
  unique (barbearia_id, wa_id),
  unique (barbearia_id, id)
);

create table public.mensagens_whatsapp (
  id           bigint generated always as identity primary key,
  barbearia_id uuid not null,
  conversa_id  uuid not null,
  wamid        text unique,            -- id da mensagem na Meta (evita processar a mesma duas vezes)
  autor        text not null check (autor in ('cliente', 'robo', 'humano')),
  texto        text not null check (char_length(texto) <= 4096),
  criado_em    timestamptz not null default now(),
  foreign key (barbearia_id, conversa_id)
    references public.conversas_whatsapp (barbearia_id, id) on delete cascade
);
create index mensagens_whatsapp_conversa_idx on public.mensagens_whatsapp (conversa_id, criado_em desc);
create index mensagens_whatsapp_criado_idx on public.mensagens_whatsapp (criado_em);
create index conversas_whatsapp_barbearia_idx on public.conversas_whatsapp (barbearia_id, ultima_mensagem_em desc);

-- ---------------------------------------------------------------------
-- Seguranca por linha: o dono le o que e da barbearia dele
-- ---------------------------------------------------------------------
alter table public.atendimento_ia     enable row level security;
alter table public.conversas_whatsapp enable row level security;
alter table public.mensagens_whatsapp enable row level security;

create policy "dono_le" on public.atendimento_ia for select to authenticated
  using (barbearia_id in (select public.minhas_barbearias()));
create policy "dono_cria" on public.atendimento_ia for insert to authenticated
  with check (barbearia_id in (select public.minhas_barbearias()));
create policy "dono_altera" on public.atendimento_ia for update to authenticated
  using (barbearia_id in (select public.minhas_barbearias()))
  with check (barbearia_id in (select public.minhas_barbearias()));

create policy "dono_le" on public.conversas_whatsapp for select to authenticated
  using (barbearia_id in (select public.minhas_barbearias()));
create policy "dono_devolve_ao_robo" on public.conversas_whatsapp for update to authenticated
  using (barbearia_id in (select public.minhas_barbearias()))
  with check (barbearia_id in (select public.minhas_barbearias()));

create policy "dono_le" on public.mensagens_whatsapp for select to authenticated
  using (barbearia_id in (select public.minhas_barbearias()));

-- Colunas que o dono pode mexer (o resto, inclusive o numero da Meta, so o administrador)
revoke all on public.atendimento_ia, public.conversas_whatsapp, public.mensagens_whatsapp from anon;
revoke insert, update, delete on public.atendimento_ia from authenticated;
grant select on public.atendimento_ia to authenticated;
grant insert (barbearia_id, ativo, nome_atendente, informacoes, pausa_humano_min) on public.atendimento_ia to authenticated;
grant update (ativo, nome_atendente, informacoes, pausa_humano_min, atualizado_em) on public.atendimento_ia to authenticated;

revoke insert, update, delete on public.conversas_whatsapp from authenticated;
grant select on public.conversas_whatsapp to authenticated;
grant update (humano_ate, motivo_humano) on public.conversas_whatsapp to authenticated;

revoke insert, update, delete on public.mensagens_whatsapp from authenticated;
grant select on public.mensagens_whatsapp to authenticated;

-- ---------------------------------------------------------------------
-- Funcoes do robo (so service_role)
-- ---------------------------------------------------------------------

-- Nome cadastrado e proximos agendamentos ativos de um telefone
create function public.robo_contexto_cliente(p_slug text, p_telefone text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  b     public.barbearias;
  v_tel text := public.telefone_digitos(p_telefone);
begin
  select * into b from public.barbearias where slug = lower(p_slug);
  if not found then raise exception using errcode = 'P0001', message = 'barbearia_indisponivel'; end if;

  return jsonb_build_object(
    'nome', (select c.nome from public.clientes c
              where c.barbearia_id = b.id and public.telefone_digitos(c.telefone) = v_tel
              order by c.criado_em limit 1),
    'agendamentos', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', a.id,
               'inicio', a.inicio,
               'servico', s.nome,
               'profissional', p.nome,
               'valor', a.valor,
               'cancelar_ate', a.inicio - make_interval(mins => b.cancelamento_ate_min)) order by a.inicio)
        from public.agendamentos a
        join public.clientes c      on c.barbearia_id = a.barbearia_id and c.id = a.cliente_id
        join public.servicos s      on s.barbearia_id = a.barbearia_id and s.id = a.servico_id
        join public.profissionais p on p.barbearia_id = a.barbearia_id and p.id = a.profissional_id
       where a.barbearia_id = b.id and public.telefone_digitos(c.telefone) = v_tel
         and a.status in ('aguardando', 'confirmado') and a.inicio > now()), '[]'::jsonb)
  );
end $$;

-- Remarcar = cancelar o antigo + agendar o novo NA MESMA TRANSACAO.
-- Se o novo horario falhar (ocupado, fora do expediente...), o cancelamento e desfeito.
-- Mantem o servico; para trocar de servico o robo cancela e agenda de novo.
create function public.publico_remarcar(p_slug text, p_agendamento_id uuid, p_telefone text,
                                        p_novo_inicio timestamptz, p_profissional_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_servico uuid;
  v_nome    text;
  r         jsonb;
begin
  select a.servico_id, c.nome into v_servico, v_nome
    from public.agendamentos a
    join public.barbearias b on b.id = a.barbearia_id
    join public.clientes c   on c.barbearia_id = a.barbearia_id and c.id = a.cliente_id
   where a.id = p_agendamento_id and b.slug = lower(p_slug)
     and public.telefone_digitos(c.telefone) = public.telefone_digitos(p_telefone);
  if not found then raise exception using errcode = 'P0001', message = 'agendamento_nao_encontrado'; end if;

  perform public.publico_cancelar(p_slug, p_agendamento_id, p_telefone);  -- valida status e prazo
  r := public.publico_agendar(p_slug, v_servico, p_profissional_id, p_novo_inicio, v_nome, p_telefone, true);
  return r || jsonb_build_object('remarcado_de', p_agendamento_id);
end $$;

-- LGPD: apaga mensagens com mais de 90 dias (a Edge Function chama de vez em quando)
create function public.limpar_mensagens_whatsapp()
returns integer
language sql security definer set search_path = ''
as $$
  with apagadas as (
    delete from public.mensagens_whatsapp where criado_em < now() - interval '90 days' returning 1
  ) select count(*)::int from apagadas
$$;

revoke all on function public.robo_contexto_cliente(text, text) from public, anon, authenticated;
revoke all on function public.publico_remarcar(text, uuid, text, timestamptz, uuid) from public, anon, authenticated;
revoke all on function public.limpar_mensagens_whatsapp() from public, anon, authenticated;
grant execute on function public.robo_contexto_cliente(text, text) to service_role;
grant execute on function public.publico_remarcar(text, uuid, text, timestamptz, uuid) to service_role;
grant execute on function public.limpar_mensagens_whatsapp() to service_role;

-- O dono ve conversas novas na hora (aviso quando o robo chama o humano)
alter publication supabase_realtime add table public.conversas_whatsapp;
