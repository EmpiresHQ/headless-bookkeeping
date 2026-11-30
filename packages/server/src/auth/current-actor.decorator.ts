import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/** The subset of an api_token row the guard attaches to the request. */
export interface AuthenticatedApiPrincipal {
  id: number;
  label: string | null;
  kind: string;
}

export interface RequestWithApiToken {
  apiToken?: AuthenticatedApiPrincipal;
}

/**
 * A stable, non-spoofable audit identity for the authenticated caller.
 *
 * The kernel has one bearer principal per token (there is no per-user login on
 * the HTTP surface), so the actor is derived from the token the guard actually
 * verified — never from a request body. The label is included because that is
 * how an operator distinguishes, for example, the SPA token from a mobile
 * session; the numeric id keeps it unique when labels repeat.
 */
export function actorFromApiToken(
  token: AuthenticatedApiPrincipal | undefined,
): string {
  if (!token) return 'unauthenticated';
  const label = token.label?.trim();
  return label && label.length > 0
    ? `api-token:${token.id}:${label}`
    : `api-token:${token.id}`;
}

/** Parameter decorator: `@CurrentActor() actor: string`. */
export const CurrentActor = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string => {
    const request = context.switchToHttp().getRequest<RequestWithApiToken>();
    return actorFromApiToken(request.apiToken);
  },
);
