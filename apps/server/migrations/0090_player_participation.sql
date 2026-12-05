-- v0.9.0 player participation. Roles become owner, admin, player and observer; campaigns gain a restricted visibility
-- mode in which players and observers receive server-filtered read models. Legacy members become observers.
ALTER TABLE pa_memberships DROP CONSTRAINT IF EXISTS pa_memberships_role_check;
UPDATE pa_memberships SET role = 'observer' WHERE role = 'member';
-- The first administrator recorded for a campaign created it and becomes its owner.
UPDATE pa_memberships m SET role = 'owner'
  WHERE m.role = 'admin' AND m.user_id = (SELECT e.member_id FROM pa_membership_events e
    WHERE e.campaign_id = m.campaign_id ORDER BY e.id LIMIT 1);
ALTER TABLE pa_memberships ADD CONSTRAINT pa_memberships_role_check CHECK (role IN ('owner', 'admin', 'player', 'observer'));

ALTER TABLE pa_membership_events DROP CONSTRAINT IF EXISTS pa_membership_events_role_check;
UPDATE pa_membership_events SET role = 'observer' WHERE role = 'member';
ALTER TABLE pa_membership_events ADD CONSTRAINT pa_membership_events_role_check
  CHECK (role IN ('owner', 'admin', 'player', 'observer', 'removed'));

ALTER TABLE pa_campaigns DROP CONSTRAINT IF EXISTS pa_campaigns_visibility_check;
ALTER TABLE pa_campaigns ADD CONSTRAINT pa_campaigns_visibility_check
  CHECK (visibility IN ('administrator-only', 'restricted', 'unrestricted-testing'));
