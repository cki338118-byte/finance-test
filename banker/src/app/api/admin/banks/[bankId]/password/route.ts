import { resetTeamPassword } from '@/server/admin';
import { json, withAdmin } from '@/server/http';

export const dynamic = 'force-dynamic';

/** Сменить пароль команды: новый пароль показывается один раз, старый и прежние входы перестают действовать. */
export const POST = withAdmin(async ({ sql, params }) => json(await resetTeamPassword(sql, params.bankId)));
