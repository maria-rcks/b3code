# Contracts

`pkg/contracts` is the Blood form of `packages/contracts`: every exported schema and every RPC
payload, success and error type, with a decoder and an encoder for the JSON the TypeScript server
reads and writes. Add `Dep { name: "contracts" }` and use the `contracts` namespace.

## Find a type

The Blood type has the TypeScript export's name: `contracts.ThreadShell`, `contracts.ServerConfig`,
`contracts.OrchestrationV2Command`. Branded ids are one-field structs (`contracts.ThreadId { value }`).
Files under `gen/` are named after the TypeScript module:

```sh
grep -rn "contracts.ServerConfig\b" pkg/contracts/gen | head
```

A shape with no export is named after where it sits (`ProjectScriptIcon`), or after the RPC method
(`ServerProbePayload`). `contracts.RpcMethod` lists every method with its payload, success and error
types in a comment, and has `parse(name)`, `name()`, `scope()` and `is_stream()`.

Fields are snake_case, with `_` appended to Blood keywords (`type_`). A field that may be absent is
`Option`, one that may also be `null` is `Option<Option<T>>` (`.None` absent, `.Some(.None)` null).
A constant such as a `type` or `_tag` discriminator is not stored: the variant or struct implies it.

## Decode and encode

```blood
let input: contracts.OrchestrationV2Command = contracts.decode(bytes)?   // fails contracts.DecodeError
contracts.encode_into(value, mut out)                                     // appends to a std.bytes.Bytes
let text: str = contracts.encode(value)
```

Decoding applies what the schema does: trimming, defaults, legacy shapes, length and pattern checks,
and dropping unknown members of forward-compatible arrays. Unknown object keys are ignored.
Encoding does not check, so build values that satisfy the schema.

`contracts.DateTime { epoch_ms }` is `Schema.DateTimeUtc`; `contracts.Json { text }` holds any JSON.

## Build an error

Errors are ordinary structs without their `_tag`; a method with several has a union of them:

```blood
let error: contracts.ServerGetConfigError = .EnvironmentAuthorizationError(contracts.EnvironmentAuthorizationError {
    message: "The authenticated token is missing required scope: ${scope.wire()}.",
    required_scope: scope,
})
contracts.encode_into(error, mut out)
```

Where the TypeScript class computes `message` with a getter, it is not a field and the client
computes it; where `message` is a field, fill it.

## Regenerate

On a machine with a T3 Code checkout with dependencies installed, and Blood:

```sh
tools/contracts-gen/run.sh ~/t3code     # rewrites pkg/contracts/gen and the round-trip dispatch
tools/contracts-gen/check.sh            # check, test, lint, build the round-trip binary
```

Never edit `gen/`. A new custom filter or regular expression in the TypeScript stops the generator or
the check until it is written by hand in `pkg/contracts/{checks,pattern,rewrite}.blood`.
