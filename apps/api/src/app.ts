import cors from 'cors';
import express, { type Express } from 'express';
import 'express-async-errors';
import helmet from 'helmet';
import { errorHandler, notFoundHandler } from './middleware/validate';
import { apiRateLimit } from './middleware/rateLimit';
import { requestId } from './middleware/requestId';
import { adminRouter } from './routes/v1/admin';
import { commercialRouter } from './routes/v1/commercial';
import { marketplaceRouter } from './routes/v1/marketplace';
import { tmsAdminRouter, tmsTenantRouter } from './routes/v1/tmsEcosystem';
import { voiceAdminRouter, voiceRouter } from './routes/v1/voice';
import { businessIntelligenceRouter } from './routes/v1/businessIntelligence';
import { managedOperationsRouter } from './routes/v1/managedOperations';
import { enterpriseRouter } from './routes/v1/enterprise';
import { customIntegrationsRouter } from './routes/v1/customIntegrations';
import { complianceReadinessRouter } from './routes/v1/complianceReadiness';
import { platformRouter } from './routes/v1/platform';
import { activityRouter } from './routes/v1/activity';
import { agentExecutionsRouter, agentsRouter } from './routes/v1/agents';
import { approvalsRouter } from './routes/v1/approvals';
import { authRouter } from './routes/v1/auth';
import { contactRouter } from './routes/v1/contact';
import { dashboardRouter } from './routes/v1/dashboard';
import { collectionRouter } from './routes/v1/collection';
import { discrepanciesRouter } from './routes/v1/discrepancies';
import { documentsRouter } from './routes/v1/documents';
import { fleetRouter } from './routes/v1/fleet';
import { healthRouter } from './routes/v1/health';
import { accountingRouter, qboCallbackHandler } from './routes/v1/accounting';
import { integrationsRouter, oauthCallbackHandler } from './routes/v1/integrations';
import { motiveCallbackHandler, trackingRouter } from './routes/v1/tracking';
import { loadTrackingRouter } from './routes/v1/loadTracking';
import { dispatchRouter } from './routes/v1/dispatch';
import { dispatchAdvancedRouter } from './routes/v1/dispatchAdvanced';
import { brokerCommunicationRouter } from './routes/v1/brokerCommunication';
import { complianceRouter } from './routes/v1/compliance';
import { intelligenceRouter } from './routes/v1/intelligence';
import { assistantRouter } from './routes/v1/assistant';
import { coordinationRouter } from './routes/v1/coordination';
import { driverCommunicationRouter } from './routes/v1/driverCommunication';
import { paymentFollowupRouter } from './routes/v1/paymentFollowups';
import { invoicesRouter } from './routes/v1/invoices';
import { loadIntakeRouter } from './routes/v1/loadIntake';
import { loadsRouter } from './routes/v1/loads';
import { workflowsRouter } from './routes/v1/workflows';
import { organizationsRouter } from './routes/v1/organizations';
import { supportRouter } from './routes/v1/support';
import { billingRouter } from './routes/v1/billing';
import { publicSupportCenterRouter, supportCenterRouter } from './routes/v1/supportCenter';
import { usageRouter } from './routes/v1/usage';
import { onboardingRouter } from './routes/v1/onboarding';
import { serviceManagementRouter } from './routes/v1/serviceManagement';
import { usersRouter } from './routes/v1/users';
import { logger } from './logger';

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: process.env.WEB_ORIGIN ?? 'http://localhost:3000', credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use(requestId);
  app.use((req, _res, next) => {
    logger.debug({ method: req.method, path: req.path, request_id: req.requestId }, 'Request');
    next();
  });

  // Health is unversioned and unauthenticated.
  app.use('/health', healthRouter);

  // OAuth callback is unauthenticated (signed state token) and must be
  // mounted ahead of the /v1 router: root-mounted v1 routers apply
  // requireAuth to every /v1/* path, so it could not live inside /v1.
  app.get('/v1/integrations/:provider/callback', oauthCallbackHandler);
  app.get('/v1/accounting/quickbooks/callback', qboCallbackHandler);
  app.get('/v1/tracking/motive/callback', motiveCallbackHandler);

  // Public support center (KB + status page) is unauthenticated for
  // the same reason: it cannot live inside the /v1 router. It still
  // gets the API rate limit.
  app.use('/v1', apiRateLimit, publicSupportCenterRouter);

  const v1 = express.Router();
  v1.use(apiRateLimit);
  v1.use('/auth', authRouter);
  v1.use('/contact-requests', contactRouter);
  v1.use('/organizations', organizationsRouter);
  v1.use('/onboarding', onboardingRouter);
  v1.use(serviceManagementRouter);
  v1.use(billingRouter);
  v1.use(usageRouter);
  v1.use(supportCenterRouter);
  v1.use('/users', usersRouter);
  v1.use('/dashboard', dashboardRouter);
  v1.use('/documents', documentsRouter);
  v1.use('/discrepancies', discrepanciesRouter);
  v1.use('/collection-tasks', collectionRouter);
  v1.use(fleetRouter);
  v1.use('/agents', agentsRouter);
  v1.use('/agent-executions', agentExecutionsRouter);
  // Mounted before integrationsRouter: its /:provider routes would
  // otherwise swallow the literal /integrations/adapters, /health and
  // /sync-runs paths below.
  v1.use(tmsTenantRouter);
  v1.use('/integrations', integrationsRouter);
  v1.use('/accounting', accountingRouter);
  v1.use(trackingRouter);
  v1.use(loadTrackingRouter);
  v1.use(dispatchRouter);
  v1.use(dispatchAdvancedRouter);
  v1.use(brokerCommunicationRouter);
  v1.use(driverCommunicationRouter);
  v1.use(paymentFollowupRouter);
  v1.use(complianceRouter);
  v1.use(intelligenceRouter);
  v1.use(assistantRouter);
  v1.use(coordinationRouter);
  v1.use('/load-intake', loadIntakeRouter);
  v1.use('/loads', loadsRouter);
  v1.use('/invoices', invoicesRouter);
  v1.use(workflowsRouter);
  v1.use(approvalsRouter);
  v1.use(activityRouter);
  v1.use(supportRouter);
  v1.use('/admin', adminRouter);
  v1.use('/admin', commercialRouter);
  v1.use('/admin', marketplaceRouter);
  v1.use('/admin', tmsAdminRouter);
  v1.use('/admin', voiceAdminRouter);
  v1.use(voiceRouter);
  v1.use(businessIntelligenceRouter);
  v1.use('/managed-operations', managedOperationsRouter);
  v1.use('/enterprise', enterpriseRouter);
  v1.use('/enterprise/custom-integrations', customIntegrationsRouter);
  v1.use('/enterprise/compliance', complianceReadinessRouter);
  v1.use('/platform', platformRouter);
  app.use('/v1', v1);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
