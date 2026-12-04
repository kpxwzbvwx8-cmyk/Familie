-- Das Ei bekommt seinen Namen.
update public.app_secrets
set value = jsonb_set(value, '{egg,name}', to_jsonb('Juna Malou'::text))
where key = 'team_mascots' and jsonb_typeof(value->'egg') = 'object';
