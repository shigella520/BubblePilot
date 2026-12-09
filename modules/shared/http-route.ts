import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  preValidationAsyncHookHandler,
} from "fastify";
import type { z } from "zod";

export type HttpMethod = "get" | "post" | "put" | "patch" | "delete";

export interface RouteAuditSpec {
  readonly action: string;
  readonly targetType: string;
}

/**
 * Compile-time proof of INV-06:
 * - Every route must explicitly declare its access boundary.
 * - Every `sensitive` route MUST declare an `audit` specification.
 */
export type RouteAccess =
  | { readonly access: "public" }
  | { readonly access: "session" }
  | { readonly access: "admin"; readonly audit?: RouteAuditSpec }
  | { readonly access: "sensitive"; readonly audit: RouteAuditSpec };

export interface RouteZodSchema<
  TParams extends z.ZodType | undefined = z.ZodType | undefined,
  TQuery extends z.ZodType | undefined = z.ZodType | undefined,
  TBody extends z.ZodType | undefined = z.ZodType | undefined,
> {
  readonly params?: TParams;
  readonly querystring?: TQuery;
  readonly body?: TBody;
  readonly response?: Readonly<Record<number, z.ZodType>>;
}

type InferOrUnknown<TSchema> = TSchema extends z.ZodType
  ? z.output<TSchema>
  : unknown;

export type TypedRouteRequest<
  TParams extends z.ZodType | undefined = undefined,
  TQuery extends z.ZodType | undefined = undefined,
  TBody extends z.ZodType | undefined = undefined,
> = Omit<FastifyRequest, "params" | "query" | "body"> & {
  readonly params: InferOrUnknown<TParams>;
  readonly query: InferOrUnknown<TQuery>;
  readonly body: InferOrUnknown<TBody>;
};

export type RouteHandler<
  TParams extends z.ZodType | undefined = undefined,
  TQuery extends z.ZodType | undefined = undefined,
  TBody extends z.ZodType | undefined = undefined,
> = (
  request: TypedRouteRequest<TParams, TQuery, TBody>,
  reply: FastifyReply,
) => unknown;

export type RouteDefinition<
  TParams extends z.ZodType | undefined = undefined,
  TQuery extends z.ZodType | undefined = undefined,
  TBody extends z.ZodType | undefined = undefined,
> = RouteAccess & {
  readonly method: HttpMethod;
  readonly url: string;
  readonly bodyLimit?: number;
  readonly schema?: RouteZodSchema<TParams, TQuery, TBody>;
  readonly handler: RouteHandler<TParams, TQuery, TBody>;
};

export interface RouteAuthGuards {
  readonly requireAdmin: preValidationAsyncHookHandler;
  readonly requireSession: preValidationAsyncHookHandler;
  readonly requireSensitive: (
    action: string,
    targetType: string,
  ) => preValidationAsyncHookHandler;
  readonly requireAuditedAdmin: (
    action: string,
    targetType: string,
  ) => preValidationAsyncHookHandler;
}

export interface HttpRouteKit {
  readonly app: FastifyInstance;
  route<
    TParams extends z.ZodType | undefined = undefined,
    TQuery extends z.ZodType | undefined = undefined,
    TBody extends z.ZodType | undefined = undefined,
  >(
    definition: RouteDefinition<TParams, TQuery, TBody>,
  ): void;
  setAudit(request: FastifyRequest, spec: RouteAuditSpec): void;
}

export function createHttpRouteKit(
  app: FastifyInstance,
  guards: RouteAuthGuards,
  setAudit: (request: FastifyRequest, spec: RouteAuditSpec) => void,
): HttpRouteKit {
  return {
    app,
    setAudit,
    route<
      TParams extends z.ZodType | undefined = undefined,
      TQuery extends z.ZodType | undefined = undefined,
      TBody extends z.ZodType | undefined = undefined,
    >(definition: RouteDefinition<TParams, TQuery, TBody>): void {
      let preValidation: preValidationAsyncHookHandler | undefined;
      switch (definition.access) {
        case "public":
          preValidation = undefined;
          break;
        case "session":
          preValidation = guards.requireSession;
          break;
        case "admin":
          preValidation = definition.audit
            ? guards.requireAuditedAdmin(
                definition.audit.action,
                definition.audit.targetType,
              )
            : guards.requireAdmin;
          break;
        case "sensitive":
          preValidation = guards.requireSensitive(
            definition.audit.action,
            definition.audit.targetType,
          );
          break;
      }

      // Attach auth, rate-limit, sensitive-grant, and audit guards to
      // `preValidation` so they ALWAYS run before Fastify Zod schema validation.
      const routeOptions = {
        ...(preValidation === undefined ? {} : { preValidation }),
        ...(definition.bodyLimit === undefined
          ? {}
          : { bodyLimit: definition.bodyLimit }),
        ...(definition.schema === undefined
          ? {}
          : { schema: definition.schema }),
      };

      app.route({
        method: definition.method.toUpperCase(),
        url: definition.url,
        ...routeOptions,
        handler: definition.handler as (
          request: FastifyRequest,
          reply: FastifyReply,
        ) => unknown,
      });
    },
  };
}
