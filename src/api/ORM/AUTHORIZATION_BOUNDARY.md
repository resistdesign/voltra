# Trusted ORM and application authorization

Voltra's ORM owns TypeInfo/schema/operation restrictions, indexing, canonical
integrity, relationships and query semantics. Trusted application handlers own
caller-specific access and disclosure. The entire former DAC subsystem has been
removed as an intentional alpha breaking change, without an allow-all stub,
deprecation layer or replacement policy framework.

Consumers must remove old DAC configuration, role resolvers and trailing context
arguments, use the single `TypeInfoORMServiceConfig`/`TypeInfoORMAPI` contract, and
audit every direct ORM caller and generated/raw route before adopting this alpha.
The owner coordinates application migrations; this PR changes no consumer repo
and makes no claim that those applications have already been audited.

```ts
const orm = new TypeInfoORMService(config);
const routes = getTypeInfoORMRouteMap(config, routeAuthConfig, {
  allowUpdateFieldOperators: false,
});
```

Generated routes expose broad operations over their configured TypeInfo map.
Their default `anyAuthorized` requires authentication; it does not provide row,
field, ownership or tenant authorization. A restricted TypeInfo map, operation
restrictions and explicit route auth help bound that surface. Mixed-access apps
should use purpose-built trusted handlers: derive scope from trusted identity,
construct allowed criteria/types/projections/order, authorize mutations and
relationships, and deliberately shape disclosure. Filtering a returned page is
not a sufficient authorization strategy or protection against indirect disclosure.

Independent Router/RouteAuthConfig, authenticated event data, Cognito/IAM/API
Gateway authorizers and MCP authentication remain unchanged. Public synthetic
demo routes remain explicitly public within their intended scope. Public
read-only Health/MCP tools do not gain destructive repair operations; existing
maintenance preview/apply and strong-consistency safeguards remain enforced.
TypeInfo denied type/field operations, implicit primary identity, criteria/sort
validation, CRUD operators and relationship restrictions continue to apply.

Positions contain only the last emitted TypeInfo-readable tuple/typed ID and
minimal public request/version metadata. A boundary is untrusted input, not a
capability or a requirement that the prior record still exists. Applications
must authorize the complete operation before invoking the ORM. No caller policy
is evaluated inside the query planner.
