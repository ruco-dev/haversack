# Acesso remoto ao Haversack (telemóvel e outros dispositivos)

Lista de verificação para ligares o Haversack ao Claude no telemóvel, ao OpenCode e a outros
dispositivos. O Mac é o único servidor: os outros dispositivos pedem-lhe coisas, e o repositório
continua a ter um só escritor.

Os comandos do Tailscale foram verificados na versão instalada (1.104.7). Se atualizares o
Tailscale, confirma com `tailscale funnel --help` e `tailscale serve --help`.

## Como funciona

```
Claude no telemóvel ─► nuvem da Anthropic ─► Tailscale Funnel (:443 /haversack) ─► haversack serve (127.0.0.1:8790)
OpenCode / Claude Code no Mac ───────────────────────────────────────► haversack serve (127.0.0.1:8790)
Claude Desktop ─► haversack mcp (ponte) ────────────────────────────────► haversack serve (127.0.0.1:8790)
```

- O servidor só ouve em `127.0.0.1`. Nada fica exposto sem o Tailscale.
- O Claude no telemóvel liga-se **a partir da nuvem da Anthropic**, não do telemóvel. Por isso
  não chega um endereço só da tailnet: é preciso o **Funnel**, que torna o endereço acessível
  pela internet. O que protege é o token (um por dispositivo), o bloqueio após falhas e o
  registo de auditoria.
- O Funnel já está a ser usado em `:443` pelo flowdeck (`127.0.0.1:8765`, no caminho `/`). O
  Haversack usa o **mesmo endereço e a mesma porta 443, no caminho `/haversack`**, sem mexer no `/`.
- **Porque não a porta 8443:** a verificação do conector corre na nuvem da Anthropic, que não
  conseguiu chegar à porta 8443 (o endereço respondia no telemóvel, mas o Claude dizia «No
  response from this URL»). Pela porta 443 passou à primeira.

## 1. Servidor a correr em segundo plano

```sh
haversack service install --repo ~/haversack-data --public-host example-macbook.tailnet-name.ts.net
haversack service status
curl -s http://127.0.0.1:8790/healthz        # deve dar {"ok":true}
```

O `--public-host` é obrigatório: o servidor recusa (403) pedidos cujo nome de anfitrião não
conheça, e o Tailscale entrega-os com o nome público.

Se tinhas um `haversack serve` a correr à mão, pára-o primeiro (Ctrl+C).

## 2. Publicar o Haversack com o Funnel (porta 443, caminho /haversack)

```sh
tailscale funnel --bg --https=443 --set-path=/haversack 8790
tailscale funnel status
```

O `status` deve mostrar, no mesmo endereço, **duas** entradas: `/` → `127.0.0.1:8765` (flowdeck,
como estava) e `/haversack` → `127.0.0.1:8790`. O Tailscale retira o prefixo `/haversack` antes de
entregar o pedido ao servidor. Se a do `/` desapareceu, algo correu mal: não continues.

Não uses `tailscale funnel reset` nem `tailscale funnel --https=443 off` (que o próprio comando
sugere ao terminar): ambos apagam **todos** os mapeamentos da porta, incluindo o do flowdeck.

Teste a partir de fora da tua rede (por exemplo, o telemóvel com os dados móveis):

```sh
curl -s https://example-macbook.tailnet-name.ts.net/haversack/healthz    # {"ok":true}
curl -s -o /dev/null -w '%{http_code}\n' -X POST \
  https://example-macbook.tailnet-name.ts.net/haversack/mcp               # 401
```

## 3. Criar o token do telemóvel (só leitura)

```sh
haversack client add claude-mobile --read-only
```

O token (`skw_…`) aparece **uma única vez**. Guarda-o já num gestor de palavras-passe. Não o
coloques em notas, no repositório nem em mensagens.

## 4. Adicionar o conector no Claude

No Claude (app ou web): **Personalizar → Conectores → Adicionar conector personalizado**.

| Campo            | Valor                                                       |
| ---------------- | ----------------------------------------------------------- |
| URL              | `https://example-macbook.tailnet-name.ts.net/haversack/mcp` |
| Nome             | `Haversack`                                                 |
| Método de início | **Chave de API**, enviada como **Authorization: Bearer**    |
| Chave            | o token do passo 3                                          |

O URL termina em `/mcp`. Sem isso dá 404.

## 5. Outros clientes

- **Claude Desktop:** sem alterações. O `haversack mcp` passa a ser uma ponte para o servidor.
- **Claude Code / OpenCode no Mac:** cria um cliente próprio (`haversack client add opencode-mac`) e:

  ```sh
  claude mcp add --transport http haversack http://127.0.0.1:8790/mcp \
    --header "Authorization: Bearer <token>"
  ```

## 6. Testar

No telemóvel:

1. Numa conversa nova, «Jane Haversack.» A Jane deve responder com o estilo dela.
2. Na mesma conversa, «Jane, …». Continua a ser ela, sem a chamar outra vez.
3. Na mesma conversa, o primeiro nome de outra persona (se tiveres). Deve trocar.
4. Numa conversa nova, «Jane, …». Não deve chamar ninguém.
5. Numa conversa nova, cola um texto que contenha «Jane Haversack». Não deve chamar ninguém.
6. Dita o nome completo por voz. Deve chamar a Jane.
7. «Haversack, onde é que eu planeava viajar?» Deve encontrar a nota da viagem a Braga.

Repete no Claude do computador, no telemóvel e noutro assistente (aceitação A8 da spec
`specs/persona-full-names.md`).

No Mac, confirma o que aconteceu:

```sh
haversack audit --client claude-mobile --last 20
```

## 7. Dar permissão de escrita ao telemóvel (mais tarde)

O âmbito de um cliente não se altera: revoga-se e cria-se outro.

```sh
haversack client revoke claude-mobile
haversack client add claude-mobile            # sem --read-only
```

Depois substitui a chave no conector. As escritas ficam nos commits como `agent:claude-mobile`.

## 8. Memória de conversas

Com a versão atual o telemóvel também pode ler e pesquisar conversas guardadas (e, com um cliente
de escrita, guardá-las). Ficam numa base de dados própria, fora do repositório e do GitHub:
`~/.local/share/haversack/conversations.db`. É a única cópia, por isso faz de vez em quando:

```sh
haversack conversations backup ~/Desktop/conversas.db
haversack conversations status
```

Para o telemóvel as ver, reinicia o serviço depois de atualizar:
`launchctl kickstart -k gui/$(id -u)/dev.haversack`.

## Se algo correr mal

| Sintoma                                             | Causa provável                                                                              |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| «No response from this URL» ao adicionar o conector | A nuvem da Anthropic não chega ao endereço: usa a porta 443 (`/haversack/mcp`), não a 8443. |
| 403 `forbidden_host`                                | O serviço foi instalado sem `--public-host`. Reinstala com o nome.                          |
| 401 com o token certo                               | Token revogado, ou copiado com espaços. Cria outro cliente.                                 |
| 429 `too_many_attempts`                             | 10 pedidos recusados em 5 minutos. Espera 5 minutos.                                        |
| 404 no `/mcp`                                       | URL sem `/mcp`, ou porta errada.                                                            |
| Não responde, `curl` fica pendurado                 | O Mac está a dormir, sem rede, ou o serviço parou: `haversack service status`.              |
| «Servidor já está a correr»                         | Há um `haversack serve` à mão a segurar o repositório. Pára-o.                              |

Registos do serviço: `~/Library/Logs/haversack/out.log` e `err.log`.

## Se suspeitares que um token vazou

```sh
haversack client revoke claude-mobile      # deixa de funcionar de imediato
haversack audit --client claude-mobile     # o que foi feito com ele
haversack client add claude-mobile         # novo token; atualiza o conector
```

Os documentos `client` e `restricted` nunca são devolvidos a agentes, com ou sem token.

## Desligar o acesso remoto

```sh
tailscale funnel --https=443 --set-path=/haversack off
tailscale funnel status                 # o / do flowdeck deve continuar
```

O servidor continua a servir o Mac. Para o parar também: `haversack service uninstall`.

## Limites a ter presentes

- **O Mac tem de estar ligado e acordado.** Em Definições do Sistema → Energia, impede o
  adormecimento automático. O serviço só corre com a tua sessão iniciada.
- Sem internet, os clientes no próprio Mac continuam a funcionar. O Claude no telemóvel não.
- O serviço guarda os caminhos absolutos do `node` e do código. Se mudares a pasta do código,
  corre `haversack service install` outra vez.

## Pedidos de fora e pedidos locais

O Funnel entrega todos os pedidos ao servidor a partir de `127.0.0.1`, por isso o endereço não
distingue a internet do próprio Mac. O que os distingue é o cabeçalho `Tailscale-Funnel-Request`,
que o Funnel acrescenta ao tráfego público (verificado no Tailscale 1.104). O servidor usa-o assim:

- `/local/*` (sync, reindex, status) responde 404 a qualquer pedido que traga esse cabeçalho,
  mesmo com o token local, e não conta como falha de autenticação.
- O bloqueio por falhas (10 em 5 min) tem um contador para o Funnel e outro para os pedidos locais.
  Quem tentar tokens pela internet bloqueia só o Funnel; o `haversack sync` e o `haversack mcp` no Mac
  continuam a funcionar. O seu telemóvel usa o Funnel, por isso partilha o contador com a
  internet: se for bloqueado, espere 5 minutos.
