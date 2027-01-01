<p align="center">
  <img src="https://fipe.chat/favicon.svg" width="80" height="80" alt="fipe.chat">
</p>

<h1 align="center">FIPE Data Pipeline</h1>

<p align="center">
  Coleta e processa dados históricos de preços de veículos da Tabela FIPE para PostgreSQL.
  <br>Parte do <a href="https://fipe.chat">fipe.chat</a> — os dados que a FIPE tem, a clareza que ela nunca deu.
</p>

<p align="center">
  <a href="https://github.com/caiopizzol/fipe-data-pipeline/releases"><img src="https://img.shields.io/github/v/release/caiopizzol/fipe-data-pipeline" alt="Release"></a>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/bun-1.x-f472b6" alt="Bun"></a>
  <a href="https://vite.plus"><img src="https://img.shields.io/badge/Vite%2B-tooling-646cff" alt="Vite+"></a>
  <a href="LICENSE">Licença MIT</a>
</p>

## Início rápido

Instale [Bun](https://bun.sh) e inicie o [Docker](https://docs.docker.com/get-docker/). Para criar um
banco vazio, execute na raiz do projeto com a porta 5433 livre. Se já tiver um `.env`, confira se
`DATABASE_URL` aponta para o banco local e remova entradas vazias de `HC_REFRESH_URL` e `FIPE_PROXY`.

```sh
[ -f .env ] || cp .env.example .env
bun install --frozen-lockfile
docker compose up -d --wait
docker compose exec -T postgres psql -U postgres -d fipe -v ON_ERROR_STOP=1 < initial.sql
bun run status
```

Para bancos existentes, consulte as [migrações](migrations/). O [SQL inicial](initial.sql) cria
a view materializada `latest_prices` e seu índice único. O comando `bun run db:push` cria as tabelas,
mas deixa a view de fora. O `status` mostra apenas contagens.

Para conferir uma mudança, use `bun run check`. Os testes criam bancos PostgreSQL 17 temporários
com Docker e os removem ao terminar. Veja os [scripts](package.json) e, com o ambiente configurado,
rode `bun src/index.ts --help` para consultar os comandos.

## Via Docker

No Docker Desktop, use `host.docker.internal:5433` em `DATABASE_URL` para acessar o banco do exemplo.
No container, `localhost` aponta para ele mesmo. Em arquivos `.env` antigos, mova os comentários
após `RATE_LIMIT_MS` e `MAX_THROTTLE_MS` para linhas próprias. O Docker os inclui no valor.

```sh
docker build -t fipe-crawler .
docker run -d --name fipe --env-file .env fipe-crawler
docker exec fipe bun src/index.ts status
```

A imagem aguarda comandos. Ela inclui a AWS CLI e os clientes do PostgreSQL 17, a mesma versão
do banco local. Fora da imagem, instale `pg_dump`, `pg_restore`, `psql` e `aws` para backup e restauração.

## Coletar preços

A [Fundação Instituto de Pesquisas Econômicas](https://veiculos.fipe.org.br) publica a Tabela FIPE
mensalmente. Este pipeline coleta apenas preços de carros (tipo 1).
Sem filtros, `bun run crawl` retoma a coleta do ano atual. Para filtrar por marca, modelo e
referência, use os códigos da FIPE. A opção `--reference` tem prioridade sobre ano e mês.

```sh
bun run crawl -- --brand 59 --model 5940 --reference 328
```

Sem `--brand`, a busca pode consultar todas as marcas. O filtro `--model` mantém abertas as marcas
pendentes e não reabre as concluídas. A coleta também retoma pendências da mesma referência fora
dos filtros de marca e modelo. Veja os formatos de listas e intervalos em `bun run crawl -- --help`.

**Cuidado com `--force`.** A opção apaga todos os checkpoints das referências selecionadas antes
de aplicar os filtros de marca e modelo. A limpeza preserva os preços, mas a coleta pode atualizá-los.

## Publicar novos meses

O `crawl` só salva preços. O site lê a view `latest_prices`, que inclui apenas meses publicados.
Sem meses publicados, `bun src/index.ts refresh` começa pelo mês mais recente da FIPE. Use
`--from 2026-01` para começar em janeiro de 2026 ou `--full-history` para todo o histórico (desde
2001). Se falhar antes da primeira publicação, repita a opção usada; sem opção, use `--from` com o
mês que falhou. Depois de publicar, ele continua do último mês publicado, sem voltar nem pular meses.

A publicação exige pelo menos um preço, 90% da contagem anterior e nenhum checkpoint pendente.
O `refresh` confirma listas vazias de modelos ou anos com uma segunda consulta. Para preços,
`nadaencontrado` fecha o checkpoint sem gravar preço. O `refresh` informa quantos ficaram sem preço
e reabre esses casos abaixo do mínimo. Esgotadas as tentativas em erros de rede, 403 ou 429, a coleta para.

Falhas na coleta ou validação retornam código 1 e deixam o mês sem publicação. A próxima execução
retoma o trabalho, inclusive atualizações pendentes da view. Se outro `refresh` estiver ativo,
o comando sai com código 0 sem enviar ping. Essa trava não bloqueia um `crawl` separado.

### Agendamento e alertas

Agende `bun src/index.ts refresh` na raiz do projeto com as variáveis de ambiente configuradas.
A coleta pode levar horas. Ajuste o tempo limite do agendador e acompanhe os logs.

Para monitorar o job, configure `HC_REFRESH_URL`. O pipeline envia `/start` ao iniciar, a URL base
no sucesso e `/fail` na falha. Falhas no monitoramento não interrompem a coleta. Para coletas longas,
recomendamos uma tolerância de pelo menos 36 horas no alerta.

### Backup e restauração

Configure `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT` e `R2_BUCKET` para usar R2 ou
armazenamento compatível com S3. Use `bun src/index.ts refresh --backup` para incluir novas
publicações e retomar backups pendentes, mesmo quando não há meses novos.

Para um backup avulso, rode `bun run backup`. O pipeline mantém os 14 dumps mais recentes em
`daily/` e até 12 mensais em `monthly/`. Vários dumps no mesmo dia ocupam várias vagas em `daily/`.

**Reserve o nome `fipe_restore_drill`.** O comando `bun run restore-drill` apaga o banco com esse
nome se ele existir, restaura o dump mais recente de `daily/`, verifica se há preços e remove o banco.

## Configuração

Só `DATABASE_URL` é obrigatória para a coleta. Consulte o [exemplo de ambiente](.env.example)
e os [valores padrão](src/config.ts). Para conferir os modelos sem classificação, siga o
[guia de prévia](FEATURE_MAP.md).

## Contribuidores

<a href="https://github.com/caiopizzol"><img src="https://github.com/caiopizzol.png" width="50" height="50" alt="caiopizzol" title="Caio Pizzol" /></a>
