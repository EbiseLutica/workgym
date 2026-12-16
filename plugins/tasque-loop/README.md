# tasque-loop

機能要件をタスク契約に分割し、契約ごとに受け入れテストを先に書かせてから実装させるための Claude Code プラグインです。契約・フック・検査スクリプト（verify）で、implementer がテストや保護されたファイルを書き換えていないことを機械的に確かめます。契約の `allow` は人間が承認する想定範囲で、その外の変更は止めずに記録し、レビューと PR 本文で人間に見せます。

```
/plugin marketplace add ebiselutica/workgym#tasque-stable
/plugin install tasque-loop@workgym
```

`/tasque-loop:run <要件>` で、下の流れをメインエージェントが進行します（要件は GitHub issue の URL・番号、本文テキスト、仕様ファイルのパス）。仕様は [docs/tasque-loop.md](../../docs/tasque-loop.md) にあります。

## 流れ

1. Claude Code のワークツリーに入った直後に `start.mjs` を走らせ、ワークツリー・基点・レビュワーの設定を確かめて、基点を記録する（`verify --phase baseline`）
2. planner が `.tasque/plan.draft.json`（契約の下書き）と受け入れテストを書く。SubagentStop フックが下書きを検査し、不正なら差し戻す（最大2回）。結果は `.tasque/plan.draft.check.json`
3. `verify --phase red` で、実装前の受け入れコマンドが落ちることを確かめる。結果は `.tasque/plan.draft.red.json`
4. ランの最初の下書きだけは、先に plan-reviewer が契約とテストをレビューする。その結果を記録してから、`render-review.mjs` が契約・テスト・Red 確認の結果・plan-reviewer の指摘をレビュー用のページ（`.tasque/tmp/review.html`）にまとめ、人間がそれを見てレビューする。直してほしい点があれば、人間の返事と plan-reviewer の指摘を planner に一度にまとめて戻し、2 からやり直す（直した後の下書きは人間だけが見る）。plan-reviewer が失敗したときは、そのことを伝えて人間のレビューに進む
5. 人間が承認したら、メインエージェントが人間の言葉をそのまま `uncertain` の `decision` に書き、`approve.mjs` で承認する。承認では全タスクのテストを `.tasque/runs/<run>/tests/` に退避して作業ツリーから外し、コミットはしない
6. タスクごとに、`commit.mjs --task <id> --tests` でそのタスクのテストを戻してコミット → `verify --phase pre`（受け入れコマンドが実装前に落ちることも確かめる）→ implementer が実装 → `verify --phase post` → 観点別の reviewer によるレビュー（最大2ラウンド）→ `commit.mjs --task` で1タスク1コミット
7. 全タスクが終わったら `verify --phase pr` を通し、PR を作る。セッションはワークツリーに残ったまま終わる
8. ワークツリーの削除はハーネス（Claude Code のセッションのアーカイブなど）に任せる。`.tasque/`（git に無視されている）はワークツリーと一緒に消えるので、承認後の記録は区切りごとに台帳へ写す

## 記録

ランの実行中に、次のスクリプトが `.tasque/runs/<run>/` に記録を残します。`ledger.mjs` がそれらをローカル台帳（`TASQUE_LEDGER_DIR`、なければ `~/.tasque/ledger`。remote のない独立した git リポジトリ）にコミットします。台帳では1ランが1ディレクトリになり、`raw/`（`.tasque/runs/<run>/` の写し）と `record.json`（集計）が入ります。区切り（テストのコミット・タスクのコミット・`verify --phase pr`）では `commit.mjs` と `verify` が同じ処理で台帳に記録し、記録するたびに `raw/` と `record.json` を今の内容にします。変化がなければコミットしません。台帳の失敗では終了コードを変えず、結果の `ledger` に載せます。

- `review-feedback.mjs --verdict changes_requested|approved --text-file <パス>`: 契約の下書きへの人間のレビュー（原文）
- `record-plan-review.mjs --report-file <パス>`: 契約の下書きへの plan-reviewer の指摘と `uncertain` の候補（Red 確認を通った下書きのハッシュつき。ランに1回だけ）。報告の文章をそのまま渡すと、スクリプトが行を読んで記録する
- `escalate.mjs` / `answer.mjs --answer-file <パス>`: implementer のエスカレーションと人間の回答
- `amend-contract.mjs --run <run> --task <id> --kind <種類> [--path <パス>]`: 回答で人間が許した例外（契約の追補。下の「人間が許す例外」）
- `collect-review.mjs --run <run> --task <id> --round <1|2> --report <観点>=<パス>...`: 記録ではなく、3観点の reviewer の報告を読んで、通し番号つきの指摘の一覧を `.tasque/tmp/` に書く。報告の形を満たさない（終わりの「以上」の行がない、崩れた指摘の行がある、など）・未読がある観点は、やり直すよう返す
- `record-review.mjs --run <run> --task <id> --round <1|2> [--decisions-file <パス>]`: 集めた指摘に、却下と重複の決定を反映して記録する（ほかは blocker・major を修正、minor・nit を繰越にする）。重複は重いほうに残し、まとめた指摘はその `duplicates` に残す
- `commit.mjs --run <run> --task <id> [--tests] --prefix <接頭辞>`: 記録ではなく、そのタスクの受け入れテスト（承認時に退避した中身を戻したもの）か、post を通ったタスクの変更（post の後に変わっていないもの）だけをコミットし、台帳にも記録する
- `amend-review.mjs --run <run> --task <id> --amendments-file <パス>`: 記録済みのレビューへの、後からの却下と指摘の追加（`tasks/<id>.review-amendments.json`。元の記録は書き換えない）
- `render-pr-body.mjs --run <run> --body-file <パス>`: 記録ではなく、PR 本文の後ろにレビュー欄（修正・却下・繰越）を記録から作って足す。全タスクの記録がそろっていなければ失敗する
- `review-packet.mjs --run <run> --task <id> --round <1|2>`: 記録ではなく、reviewer に読ませる資料（契約・要件・post の結果・変更したファイルの一覧）を `.tasque/tmp/` に書く。既存のファイルの差分はファイルごとの `.diff` に分けて書き、資料にはパスだけを載せる
- `verify --phase post`: post の試行履歴（`tasks/<id>.post-history.json`）
- `ledger.mjs --run <run> [--note-file <パス>]`: 台帳へのランの記録（`raw/` と `record.json`）。`--note-file` を渡すと、ランを回して気づいた tasque の課題の自由記述を `notes.md` に追記してから記録する（台帳では `raw/notes.md`）。呼ぶたびに今の内容に置き換えて、変化があればそのランのパスだけをコミットする。承認済みでない、台帳が使えない、コミットに失敗したときは exit 1。コミットに失敗したら、もう一度呼べばその時点の内容でコミットされる

人間や LLM の文章は、シェルで展開されないようにファイルで渡します。

## verify のフェーズ

| フェーズ | いつ | 何を確かめるか |
| --- | --- | --- |
| `baseline` | worktree 作成直後、planner より前 | HEAD・ブランチ・日時と、`test_cmd` の結果を `.tasque/baseline.json` に記録する。全体テストが落ちれば exit 1（ランを始めない） |
| `red` | 承認前 | 下書きの受け入れコマンドを実行する。通常の失敗（✖ Red）だけが期待どおりで、実装前から通った・コマンドが壊れている・タイムアウトは warning として表示する |
| `pre` | 各タスクの実装前 | 作業ツリーがクリーン、テストがコミット済み、ベースブランチの上にいない、契約の `delete` のファイルが追跡済みであること。続けてそのタスクの受け入れコマンドを走らせ、落ちること（Red）と、作業ツリーを変えないことを確かめる。落ちなければ（通った・壊れている・タイムアウト）、`accept_red` の追補がない限り不合格。通ればタスクの基点を記録する（同じタスクにはもう使えない） |
| `post` | 各タスクの実装後 | 最初に、`delete` と削除の追補のファイルのうち、まだ追跡されているものを `git rm` で消す。そのうえで、変更がプロジェクト内で、保護パス（`.git`・`.claude`・`CLAUDE.md`・`tasque.config.json`・`.gitignore`）と `deny` に当たらず（追跡済みのファイルの削除は `delete` と削除の追補に挙がったものだけ）、消したファイルが消えたままで、どのタスクのテストも変わっておらず（追補で許したパスは除く）、ファイル名がどの OS でも扱え（Windows で使えない文字・末尾のドットや空白・予約名がない）、受け入れコマンドが通ること。差分の量は `diff` に記録するだけで、合否には使わない（`delete` どおりの削除は数えず、`diff.deleted` に記録する）。`allow` の外の変更では落とさず、`diff.outside_allow` に記録する（レビュー資料と PR 本文に載る）。変更の一覧は受け入れコマンドの実行後のもので判定する |
| `pr` | 全タスクの後 | 承認時の基点コミットからの変更がプロジェクト内で保護パスに当たらず（削除はどれかのタスクの `delete` か削除の追補に挙がっている）、どのタスクの `allow` にも一致しない変更は `diff.outside_allow` に記録し、テストが承認時のまま（sha256。追補で編集を許したテストは除く）で、ファイル名がどの OS でも扱え、`test_cmd` と全タスクの受け入れコマンドが通ること。差分の量は記録するだけ（`delete` どおりの削除は数えず、`diff.deleted` に記録する） |

承認（`approve.mjs`）は次を満たさないと拒否します。

- 下書きの検査が ok で、検査時・Red 確認時・現在の契約とテストのハッシュが一致する（`decision` はハッシュに含めない）
- `.tasque/baseline.json` があり、基点の全体テストが通っている
- 現在のブランチが契約の `base` ではなく、HEAD が detached でない

コマンドの結果は `pass`・`fail`・`broken`（コマンドが見つからない、起動できない、出力が多すぎる、想定外のシグナル）・`timeout` に分類します。タイムアウト時はプロセスツリーごと止めます。

## 設定（tasque.config.json）

プロジェクトルート（`.tasque/` を置くディレクトリ）に置きます。すべて任意です。

| キー | 既定値 | 説明 |
| --- | --- | --- |
| `test_cmd` | `null` | プロジェクト全体のテスト。文字列か `{ "cmd": "...", "cwd": "packages/app" }`。`baseline` と `pr` で走らせる |
| `diff_exclude` | `[]` | 記録する diff 量の計算から外すパスの glob（lockfile、生成物など）。スコープの照合からは外さない |
| `command_timeout_sec` | `600` | コマンド1本あたりのタイムアウト |
| `read_outside` | `[]` | tasque-loop のエージェントにも読み取り（Read・Glob・Grep）を許す、プロジェクト外のディレクトリ。プロジェクトからの相対パスか絶対パス。モノレポの隣のパッケージなどを読ませるときに使う。書き込みは許さない |

契約の受け入れコマンドには `cwd`（プロジェクトルートからの相対パス）を指定できます。

## ファイルの削除

- 既存の（追跡済みの）ファイルを消すときは、planner が契約のタスクに `delete`（1ファイルずつのパスの配列）を書き、人間が承認時に確かめます。implementer の実装が終わった後、そのタスクの `post` が `git rm` で消し、そのタスクのコミットに入ります。implementer は消す前の中身を読めるので、改名・移動も、元のファイルを同じタスクの `delete` に書いて表します。`delete` どおりの削除は記録する差分の量に数えず、件数を記録します
- planner と implementer が誤って作ったファイルは、プラグインに同梱した MCP サーバー（`.mcp.json` の `fs`）の `delete_file` ツールで消せます。消せるのは git 未追跡の通常のファイルだけで、パスは絶対パスで指定します。消してよいパスかどうかは Write と同じ判定（`deny`・保護パス・他タスクのテスト）でガードが決め、通れば権限の確認なしで許可します。planner と implementer 以外はこのツールを使えません

## 人間が許す例外（契約の追補）

承認後に契約と現実がずれたとき（改名の元のファイルを消す必要がある、テストが誤っている、など）は、implementer が止まってエスカレーションし、人間が回答で例外を許せば、メインエージェントが `amend-contract.mjs` で追補として記録します（`.tasque/runs/<run>/amendments.json`。承認済みの契約は書き換えません）。

- 種類は `delete`（追跡済みのファイルの削除。`post` が消す）、`edit_denied`（`deny` に一致するファイルの編集）、`edit_test`（受け入れテストの編集）、`accept_red`（`pre` で受け入れコマンドが実装前に落ちなかったまま進める）の4つです
- `accept_red` 以外は1件につき1つのパスで、`accept_red` はパスを持たずタスク単位です。どれも回答済みのエスカレーションに紐づきます。ガードと検査は、書かれた名前と完全に一致するパスだけを開けます
- 保護パスは追補でも開けません。git に無視されるファイルは追補の対象にせず、人間が指示したときだけメインエージェントが変えます
- 追補はレビュー資料と PR 本文に載り、台帳にも記録されます

`tasque.config.json` は必ずコミットしてください。git に無視されていると新しい worktree に入らず既定値で動いてしまうため、`baseline`・`red`・`pre` で warning を出します。

## ユーザー設定（~/.claude/tasque-loop.json）

マシンやアカウントに依存する設定は、プロジェクトではなくユーザー単位のファイルに置きます（`CLAUDE_CONFIG_DIR` があればその下）。コミットはしません。すべて任意です。

```json
{
  "reviewer": {
    "mode": "codex",
    "codex_models": { "heavy": "gpt-6.2-sol", "light": "gpt-6-luna" }
  }
}
```

| キー | 既定値 | 説明 |
| --- | --- | --- |
| `reviewer.mode` | `"claude"` | `claude` は reviewer と plan-reviewer をサブエージェントで動かします。`codex` はローカルの codex CLI（サインイン済み）で動かします。implementer と planner は変わりません |
| `reviewer.codex_models.heavy` | `"gpt-6.2-sol"` | codex モードで opus の枠（plan-reviewer、要件・正確性の reviewer）に使うモデル |
| `reviewer.codex_models.light` | `"gpt-6-luna"` | codex モードで sonnet の枠（整合の reviewer）に使うモデル |

codex モードでは、`codex-review.mjs` がエージェントの定義と依頼をつないだプロンプトを `codex exec --sandbox read-only --ephemeral` に渡し、最後の返答をファイルに書きます。run スキルは最初に `start.mjs` で設定を読み、codex がサインインしていなければ止まります。codex が失敗したときに Claude のレビュワーへ切り替えることはしません。

## モノレポ

プロジェクトはリポジトリのサブディレクトリでも構いません。検査は git の出力をリポジトリ全体で受け取り、プロジェクトからの相対パスに直して照合します。プロジェクトの外の変更はスコープ違反になります。

Claude Code は worktree に入っても `CLAUDE_PROJECT_DIR` を元のリポジトリのまま渡すため、フックと CLI は作業場所（cwd）側の worktree をプロジェクトとして扱います。`CLAUDE_PROJECT_DIR` がリポジトリのサブディレクトリなら、同じオフセットを worktree 側にも適用します。

## 注意

- `red`・`post`・`pr` は planner や implementer が書いたコードを実行します。Claude Code のサンドボックス（macOS・Linux・WSL2）を有効にして使うことを勧めます。ネイティブの Windows にはサンドボックスがなく、特に `red` は人間の承認前、つまりレビュー前のコードを実行します
- レビュー用のページのビューア（`viewer/`、Vite + Vue）を変えたら、`viewer/` で `npm ci && npm run build` を実行し、ビルド結果の `viewer/dist/review.html` もコミットしてください。プラグインを使う側はビルドせず、この HTML をそのまま使います
- スキルを使わずに手で回す場合も、テストのコミットは `git add -A` ではなく、`commit.mjs --task <id> --tests` で行ってください（承認時に退避したテストを戻し、そのタスクの `tests` に挙げたパスだけをコミットします）
