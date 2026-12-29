import { Router, type RequestHandler } from "express";
import type { ActorContextService } from "./actor-context.service";

/**
 * Only route in this slice: a read-only identity probe that proves the authentication path
 * end to end. It returns the ActorContext the rest of the system will see, plus name and email.
 */
export function createAuthRouter(authenticate: RequestHandler, actors?: ActorContextService): Router {
  const router = Router();

  router.get("/me", authenticate, async (req, res, next) => {
    try {
      const actor = req.actor!;
      let name: string | null = null;
      let email: string | null = null;
      if (actors) {
        const user = await actors.me(actor.userId);
        name = user.name;
        email = user.email;
      }
      res.json({
        userId: actor.userId,
        name,
        email,
        status: actor.status,
        roles: [...actor.roles].sort(),
        profileIds: actor.profileIds,
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
