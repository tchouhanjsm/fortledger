// Presentation only: the update supervisor and encrypted-backup/readiness
// checks are the sole authorities for update eligibility. Never infer
// safe in-place patchability merely from an installer download URL.
const SHA=/^[a-f0-9]{40}$/i;
const OFFICIAL_ARTIFACT=/^https:\/\/github\.com\/tchouhanjsm\/fortledger\/actions\/runs\/[0-9]+\/artifacts\/[0-9]+$/;
export function chooseWindowsUpdateAction(state,readiness){
  const source=state?.platform==='windows'&&
    state.state==='source_update_available'&&state.available===true&&
    SHA.test(state.target_sha||'');
  const candidate=state?.platform==='windows'&&
    state.state==='installer_update_available'&&state.available===true&&
    OFFICIAL_ARTIFACT.test(state.download_url||'');
  const readyTarget=readiness?.ready===true&&readiness.update_mode==='code_only'&&
    SHA.test(readiness.target_sha||'');
  const sameTarget=SHA.test(state?.target_sha||'')&&readyTarget&&
    state.target_sha.toLowerCase()===readiness.target_sha.toLowerCase();
  const readinessTarget=SHA.test(readiness?.target_sha||'');
  const matchingReadiness=readinessTarget&&SHA.test(state?.target_sha||'')&&
    state.target_sha.toLowerCase()===readiness.target_sha.toLowerCase();
  const nativeFallback=Boolean(source&&matchingReadiness&&readiness?.ready===false&&
    readiness.installer_required===true&&OFFICIAL_ARTIFACT.test(readiness.installer_download_url||''));
  const changed=Boolean((source||candidate)&&
    (readyTarget||source&&readinessTarget)&&!matchingReadiness);
  const inPlace=Boolean((source||candidate)&&sameTarget);
  return {
    in_place_ready:inPlace,
    show_verified_installer:Boolean((candidate&&!inPlace&&!changed)||nativeFallback),
    installer_download_url:nativeFallback?readiness.installer_download_url:
      candidate&&!inPlace&&!changed?state.download_url:null,
    show_in_place:inPlace,
    guidance:changed?
      'The available update changed during verification. Check for updates again before applying or downloading it.':
      inPlace?
      'Finish staff work, then apply the update. FortLedger verifies an encrypted checkpoint before restarting. No installer is needed.':
      nativeFallback?
      'Finish staff work and close FortLedger before running the verified installer. Setup creates and verifies an encrypted checkpoint automatically.':
      source&&matchingReadiness&&readiness.installer_required===true?
      'This revision requires an installer; the exact verified installer is not yet available. Do not download an older build.':
      source?
      'Resolve the items below, then check for updates again.':
      candidate?
      'Review the items below. If you use the verified installer, finish staff work and close FortLedger first.':
      'No newer verified Windows installer candidate is available. Existing hotel records are unchanged.'
  };
}
