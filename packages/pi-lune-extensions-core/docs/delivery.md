# Message delivery

`MessageDelivery` tells the agent what happened outside its run, such as the end of a
background job. Each message arrives once, also when the user interrupts the agent.

`pi.sendMessage()` alone cannot promise that. While the agent works, it puts the message into
a queue, and Pi empties the queue when the user presses Esc or edits queued messages. The
extension is not told. `MessageDelivery` leaves the message with your extension until Pi can
store it in the session at once.

## Example

```ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MessageDelivery } from "@lune_99/pi-lune-extensions-core/delivery";

export default function (pi: ExtensionAPI): void {
    let ended: string[] = [];
    let delivery: MessageDelivery | undefined;

    const onJobEnd = (summary: string): void => {
        ended.push(summary);
        delivery?.request();
    };

    pi.on("session_start", (_event, ctx) => {
        delivery = new MessageDelivery(pi, ctx, {
            take: () => {
                const content = ended.splice(0).join("\n\n");
                return content ? [{ customType: "example.jobs", content, display: true }] : [];
            },
        });
        // Start the jobs with onJobEnd here.
    });

    pi.on("session_shutdown", () => {
        delivery?.dispose();
        delivery = undefined;
        ended = [];
    });
}
```

- **Your extension keeps the messages.** `take()` gives them up. It is called only when they can
  be delivered, and everything it returns is delivered, so it must not return a message twice.
  Combine results that belong together into one message there.
- **`request()` says that `take()` has something new.** Without it `take()` is never called.
- **One delivery belongs to one session.** Create it in `session_start` and dispose it in
  `session_shutdown`; Pi rejects the old context afterwards. A later `request()`, from a job that
  outlives the session, does nothing.

## When a message arrives

| The agent                | The message                                                               |
| ------------------------ | ------------------------------------------------------------------------- |
| works                    | is stored at the end of the current turn, and the run goes on to read it  |
| is idle                  | starts a run                                                              |
| starts a run just now    | is stored before the message that started the run                         |
| was just interrupted     | is stored without starting a run; the agent reads it with the next prompt |
| compacts or runs /tree   | waits until that has ended                                                |
| gets a prompt just typed | waits until the run of that prompt has begun                              |

An idle agent is started after 300 ms without a further `request()`, and at most one second
after the first, so results that end close together arrive together. `quietMs` changes the
300 ms; `0` starts the agent at once.

## Branches

After `/tree` the agent is on another branch and may know nothing of your job. Decide in `take()`:
return only what belongs to the active branch (`ctx.sessionManager.getBranch()`), and drop or
keep the rest. If you keep it, call `request()` in `session_tree` when its branch is active again.

## Messages that other extensions add

Pi sends extensions no `message_start` or `message_end` for a message that is stored at the end
of a turn. An extension that must know of it can look at the session entries, for example in
`turn_start`.

## Starting a run for another reason

`StartGate` is the part that finds a moment to start a run from an idle session. Use it alone
when your extension starts runs without a message that has to survive, such as a timer.

```ts
const gate = new StartGate(pi, {
    wanted: () => due,
    ready: () => ctx.isIdle(),
    open: () => pi.sendMessage(reminder, { triggerTurn: true }),
});

gate.request();
```

It checks `ready()` and calls `open()` in the same step. It also waits while a message the user
typed is on its way: Pi rejects that message when another run starts first, and its text is lost.

The gate, and so `MessageDelivery`, learns of a typed message from Pi's `input` event. Pi calls the
`input` handlers of all extensions one after another, so while a slow handler of an extension that
was loaded earlier still holds the message, the gate cannot know about it.
