import { Hono } from 'hono';
import type { AppVariables } from '../types';
import admin from './admin';
import adminWhatsApp from './adminWhatsApp';
import affiliatePortal from './affiliatePortal';
import hotspot from './hotspot';
import nas from './nas';
import payments from './payments';
import packageAudiences from './packageAudiences';
import pppoe from './ppoe';
import radiusRest from './radiusRest';

const routes = new Hono<{ Variables: AppVariables }>();

routes.route('/admin', admin);
routes.route('/affiliates', affiliatePortal);
routes.route('/admin/whatsapp', adminWhatsApp);
routes.route('/admin', packageAudiences);
routes.route('/hotspot', hotspot);
routes.route('/nas', nas);
routes.route('/payments', payments);
routes.route('/ppoe', pppoe);
routes.route('/radius/rest', radiusRest);

export default routes;
