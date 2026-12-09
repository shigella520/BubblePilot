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

export interface RouteZodSchema {
  readonly params?: z.ZodType;
  readonly querystring?: z.ZodType;
  readonly body?: z.ZodType;
  readonly response?: Readonly<Record<number, z.ZodType>>;
}

export type RouteHandler = (
  request: FastifyRequest,
  reply: FastifyReply,
) => unknown;

export type RouteDefinition = RouteAccess & {
  readonly method: HttpMethod;
  readonly url: string;
  readonly bodyLimit?: number;
  readonly schema?: RouteZodSchema;
  readonly handler: RouteHandler;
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
  route(definition: RouteDefinition): void;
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
    route(definition: RouteDefinition): void {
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
        handler: definition.handler,
      });
    },
  };
}
