# Agente de IA no WhatsApp

Robô que responde os clientes da barbearia no WhatsApp: tira dúvidas (preços, serviços, endereço, funcionamento), **agenda, remarca e cancela** direto na agenda do app e passa a conversa para o dono quando precisa.

## Como funciona

```
Cliente (WhatsApp) ──► Meta Cloud API ──► Edge Function whatsapp-webhook (Supabase)
                                             │  confere assinatura, responde 200 na hora
                                             │  grava a mensagem, espera ~3,5 s para juntar mensagens seguidas
                                             ├─► Gemini (IA) ◄─► ferramentas
                                             │      ver_horarios_livres · agendar · meus_agendamentos
                                             │      cancelar_agendamento · remarcar_agendamento · chamar_atendente
                                             │         └─► publico_ocupacao / publico_agendar / publico_cancelar / publico_remarcar
                                             └─► envia a resposta pelo WhatsApp
Dono responde pelo app WhatsApp Business (coexistência) ──► "eco" ──► robô fica calado nessa conversa
```

| Decisão | Motivo |
| --- | --- |
| Reaproveita as funções da página pública (`publico_*`) | Mesmas regras de horário, limite por telefone e choque de horário. Exige o **agendamento online ligado**. |
| Telefone das ferramentas = número de quem escreveu | Ninguém mexe no agendamento de outra pessoa, mesmo pedindo ao robô. |
| Remarcar numa transação só (`publico_remarcar`) | Se o horário novo falhar, o antigo não é cancelado. |
| Robô pausa quando o dono responde ou chama o atendente | Evita robô e pessoa falando ao mesmo tempo. Pausa padrão: 180 min (`pausa_humano_min`). |
| IA isolada em `gemini.js` | Trocar para Gemini pago, Claude etc. = um arquivo novo, sem mexer no resto. |
| Mensagens guardadas 90 dias | Contexto para o robô e auditoria; LGPD (limpeza automática). |
| Áudio/foto: resposta fixa, sem IA | Economiza cota; o robô pede para escrever. |
| Mais de 30 mensagens/hora do mesmo número | Robô pausa 1 h (proteção contra abuso e contra estourar a cota da IA). |

Arquivos: `supabase/atendimento_ia.sql` (banco) e `supabase/functions/whatsapp-webhook/` (handler, agente, gemini, whatsapp, banco, horarios). Testes: `test/whatsapp-*.test.js`.

## Passo a passo (fase de teste, sem mexer no número do Adriano)

### 1. Chave do Gemini
1. Entre em https://aistudio.google.com com a sua conta Google > **Get API key** > criar chave.
2. Em **Rate limits** do AI Studio, confira qual modelo Flash tem cota gratuita e anote o nome (ex.: `gemini-3.8-flash`). Se for diferente do padrão, configure `GEMINI_MODEL`.

> **Atenção (LGPD):** no plano gratuito o Google pode usar as conversas e revisores humanos podem lê-las. Para teste serve. **Antes de atender clientes reais**, ative o faturamento no projeto do Google Cloud ligado à chave: aí o uso passa a ser "serviço pago" e os dados não são usados para treino. O custo de uma barbearia é de centavos por mês.

### 2. App na Meta (gera um número de teste gratuito)
1. https://developers.facebook.com > **Meus apps** > Criar app > tipo **Negócios** > adicionar o caso de uso **WhatsApp**.
2. Em WhatsApp > **Configuração da API**: anote o **Phone number ID** do número de teste e cadastre o seu celular como destinatário de teste.
3. **Token permanente:** Business Manager > Usuários do sistema > criar (admin) > gerar token com `whatsapp_business_messaging` e `whatsapp_business_management`. (O token temporário da tela vence em 24 h.)
4. Configurações do app > Básico > copie o **Chave secreta do app** (App Secret).

### 3. Banco e Edge Function (o Claude pode fazer com o seu "ok")
1. Aplicar `supabase/atendimento_ia.sql`.
2. Publicar a função `whatsapp-webhook` com **verify_jwt = false** (quem chama é a Meta; a proteção é a assinatura).
3. Secrets da função (Supabase > Edge Functions > Secrets):
   - `META_APP_SECRET`, `WHATSAPP_TOKEN`, `GEMINI_API_KEY`
   - `WHATSAPP_VERIFY_TOKEN` (um texto qualquer que você inventa, ex. `barbeiro-2026-xyz`)
   - opcionais: `GEMINI_MODEL`, `WHATSAPP_GRAPH_VERSION`, `AGRUPAR_MS`
4. Ligar o robô para a barbearia:
   ```sql
   insert into public.atendimento_ia (barbearia_id, ativo, wa_phone_number_id, informacoes)
   values ('<id da barbearia>', true, '<Phone number ID>', 'Aceitamos Pix, cartão e dinheiro. Estacionamento na rua.');
   ```

### 4. Ligar o webhook na Meta
WhatsApp > Configuração > Webhook:
- URL: `https://dmjpxssrhwrfarnfuqzv.supabase.co/functions/v1/whatsapp-webhook`
- Token de verificação: o mesmo `WHATSAPP_VERIFY_TOKEN`
- Assinar o campo **messages** (e, na produção com coexistência, **smb_message_echoes**).

### 5. Testar (roteiro)
Do seu celular, mande para o número de teste: "oi" · "quanto é o corte?" · "tem horário amanhã de tarde?" · confirme um horário · "quais são meus horários?" · "muda para sábado 10h" · "cancela" · "quero falar com o Adriano" · um áudio. Confira cada passo na Agenda do app.

## Produção com o número do Adriano (coexistência)

- O número continua no app WhatsApp Business do Adriano; o robô responde pela API e ele pode assumir pelo celular a qualquer momento.
- A conexão por coexistência é feita pelo **Embedded Signup** da Meta. Para um app próprio, a Meta exige que o dono do app seja **Tech Provider** (verificação da empresa no Business Manager). Combina com o seu plano de vender para várias barbearias. Alternativa: um provedor oficial (BSP) que já faz a coexistência.
- Pré-requisitos do Adriano: app WhatsApp Business atualizado, acesso de administrador ao portfólio do negócio na Meta e **forma de pagamento cadastrada** (a Meta cobra direto dele).
- Custo da Meta (Brasil, desde 01/10/2026): respostas de atendimento (dentro de 24 h da mensagem do cliente) têm 1.000 grátis por mês por número; depois, cerca de US$ 0,0068 cada. Mensagem que a barbearia inicia (lembrete, campanha) exige modelo pago. Confira a tabela da Meta antes de precificar.
- Política da Meta (2026): robôs de IA "de uso geral" são proibidos; atendimento de empresa (dúvidas, agendamentos) é permitido. Por isso o robô recusa assuntos fora da barbearia.

## Pendências conhecidas

- Tela no app para o dono ligar/desligar o robô, editar "informações" e ver/devolver conversas pausadas (as tabelas e permissões já existem; o Realtime de `conversas_whatsapp` está ligado).
- Aviso ao dono quando o robô chama o atendente: hoje ele vê a conversa no próprio WhatsApp Business; o aviso no app vem com a tela acima.
- Lembrete automático de horário (precisa de modelo de mensagem pago).
