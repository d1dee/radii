-- Repair databases whose affiliate tables were renamed without updating actor checks.
-- Keep this atomic: no writer may observe the constraints temporarily removed.
DO $affiliate_actors$
BEGIN
    LOCK TABLE public.commission_withdrawal_intent,
        public.commission_withdrawal_event, public.affiliate_portal_audit
        IN ACCESS EXCLUSIVE MODE;

    ALTER TABLE public.commission_withdrawal_intent
        DROP CONSTRAINT commission_withdrawal_intent_actor_check;
    ALTER TABLE public.commission_withdrawal_event
        DROP CONSTRAINT commission_withdrawal_actor_check;

    UPDATE public.commission_withdrawal_intent
        SET actor_type = 'AFFILIATE' WHERE actor_type = 'AGENT';
    UPDATE public.commission_withdrawal_event
        SET actor_type = 'AFFILIATE' WHERE actor_type = 'AGENT';
    UPDATE public.affiliate_portal_audit
        SET actor_type = 'AFFILIATE' WHERE actor_type = 'AGENT';

    ALTER TABLE public.commission_withdrawal_intent
        ADD CONSTRAINT commission_withdrawal_intent_actor_check CHECK
        (actor_type IN ('ADMIN', 'AFFILIATE')
            AND (actor_type <> 'ADMIN' OR actor_user_id = tenant_admin_id));
    ALTER TABLE public.commission_withdrawal_event
        ADD CONSTRAINT commission_withdrawal_actor_check CHECK
        ((actor_type = 'ADMIN' AND actor_admin_id IS NOT NULL
            AND actor_affiliate_user_id IS NULL)
        OR (actor_type = 'AFFILIATE' AND actor_admin_id IS NULL
            AND actor_affiliate_user_id IS NOT NULL));
    -- Historical payout snapshots and financial values remain untouched.
END
$affiliate_actors$;
