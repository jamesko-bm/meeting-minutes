-- 내부용 권한 함수는 로그인한 사용자(정책 평가)만 실행. 익명 실행 막기
revoke execute on function public.my_member_id() from public, anon;
revoke execute on function public.my_role() from public, anon;
revoke execute on function public.is_staff() from public, anon;
revoke execute on function public.is_admin() from public, anon;
revoke execute on function public.can_access_meeting(bigint) from public, anon;
grant execute on function public.my_member_id() to authenticated;
grant execute on function public.my_role() to authenticated;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.can_access_meeting(bigint) to authenticated;
-- 경로 고정
alter function public.storage_meeting_id(text) set search_path = public;
