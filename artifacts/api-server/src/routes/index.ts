import { Router, type IRouter } from "express";
import healthRouter from "./health";
import reportsRouter from "./reports";
import templatesRouter from "./templates";
import settingsRouter from "./settings";
import aiRouter from "./ai";

const router: IRouter = Router();

router.use(healthRouter);
router.use(reportsRouter);
router.use(templatesRouter);
router.use(settingsRouter);
router.use(aiRouter);

export default router;
