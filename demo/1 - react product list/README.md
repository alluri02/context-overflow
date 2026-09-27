# Demo 1 - React product list crash (bug-fix workflow)

Based on a very common Stack Overflow question:
[React state undefined with useEffect and useState](https://stackoverflow.com/questions/73608647/react-state-undefined-with-useeffect-and-usestate).
`useState()` starts as `undefined`, so `products.map` throws on the first render,
before the fetch resolves.

The developer first pastes only the console error and the component. The demo
shows how the score reacts as the real evidence arrives: first the stack trace,
then the file the stack names.

## Files

- `prompt.txt` - the paste: task, browser console (14 identical Vite HMR lines,
  the React DevTools banner, the one-line error) and a pasted copy of
  `src/components/ProductList.jsx`. It has no stack trace.
- `evidence/console-stack.txt` - the expanded stack trace from the browser
  console.
- `evidence/src/components/ProductList.jsx` - the component the stack names.
- `evidence/src/api/products.js` - its data helper.

Use a **plain Copilot chat, not a project**. A project workspace would already
contain the file, and the point here is to watch the score change when you
supply it.

## Steps

1. **Paste the question.** Paste all of `prompt.txt` and send. The review opens
   and nothing is sent. Expect:
   - Workflow `bug-fix`.
   - Evidence Coverage **28.5% · insufficient**: the console shows the error,
     but nothing locates it in code.
   - No reduction yet: the paste contains source code, which is kept whole.
2. **Add the missing stack trace.** Choose **@ Add evidence -> Add terminal
   output**, paste `evidence/console-stack.txt`, click **Insert terminal
   output**, then **Use edited prompt and rescore**. Coverage rises to
   **33.5%**: the failure is now located at
   `src/components/ProductList.jsx:14:17`.
3. **Attach the files the stack names.** Choose **@ Add evidence -> Attach
   files -> Upload from this computer…** and pick both
   `evidence/src/components/ProductList.jsx` and `evidence/src/App.jsx`. The
   panel rescores automatically. Coverage rises to **58.5%**:
   - The failure point now resolves to a supplied file, and the code at the
     failing frame counts as causal evidence for the fix.
   - CQ-01 finds that the pasted copy matches the attached file, so the copy
     becomes a one-line reference, and tokens drop from about 600 to about 390.
   - The named-file list is now empty. Library frames such as
     `node_modules/.vite/deps/...` are never listed, because they are not
     files you can supply.
4. **Model suggestion.** The **Model suggestion** card keeps the current model
   for this bug fix. Optional: change the first line of the prompt to
   `Write unit tests for the following component. Return only the test file.`
   and rescore. The card now suggests a fast model such as `gpt-5.4-mini`,
   because writing tests for supplied code is routine. Change it back before
   sending.
5. **Send.** Click **Go ahead with edited prompt**. The model receives the
   reduced prompt and `ProductList.jsx` as an attachment. The evidence is still
   insufficient (the stack shows where it failed, not why `products` is
   undefined), so direct file edits stay blocked. The model is told this is the
   user's reviewed prompt, so it answers with the fix as a suggested diff
   instead of trying to work around the block.

## What to point out

- Each piece of evidence moves the score for a stated reason:
  28.5% -> 33.5% -> 58.5%.
- Attaching the real file both resolves the failure point and removes the
  duplicate pasted copy.
