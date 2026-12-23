# `@forkcast/ext-mock-http`

Mountable offline `curl` plugin for **ForkCast** — build zero-backend interactive REST API / SDK tutorials where readers click **Take Over** and run `curl ... | jq ...` against realistic mocked endpoints.

## Usage

```ts
import { BashkitWasmAdapter } from "@forkcast/core";
import { createMockHttpPlugin } from "@forkcast/ext-mock-http";

const adapter = new BashkitWasmAdapter({
  plugins: [
    createMockHttpPlugin({
      routes: [
        { method: "GET", path: "/orders", body: { items: [{ id: 1 }, { id: 2 }] } },
        { method: "GET", path: "/orders/:id", body: (req) => ({ id: req.params.id }) },
      ],
    }),
  ],
});
```

You can also place a `/workspace/mock-routes.json` array inside any `.fcast.json` recording so routes are completely declarative and editable live by learners!
