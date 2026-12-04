# Await every promise a Telegraf handler starts

- Lesson: In a nestjs-telegraf handler (`@Start`, `@Command`, `@Action`), await or return every promise it starts, such as an app link send after `ctx.reply`. A method that returns `void` and starts a cache call, like `storeLoginSession`, must catch that call's rejection itself, because no caller can await it.
- Why: nestjs-telegraf awaits the handler and Telegraf passes its rejection to `bot.catch`, but a promise the handler does not await rejects with nothing waiting on it. The api registers no `unhandledRejection` handler, so under Node's default that rejection ends the process. In #7487, a spec that made the send reject killed the Jest worker ("Jest worker encountered 4 child process exceptions, exceeding retry limit") until `onStart` and `onOpenApp` awaited it.
- Source: #7487 (oxlint `no-floating-promises`, turned on in #7452)
