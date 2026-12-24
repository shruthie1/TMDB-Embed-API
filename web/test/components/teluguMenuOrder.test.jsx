import {describe,it,expect,vi,afterEach} from 'vitest';
import {render,fireEvent,cleanup} from '@testing-library/react';
import VideoMenu from '../../components/player/VideoMenu';
import AudioMenu from '../../components/player/AudioMenu';
import {menuLanguages,orderMenuChoices,orderAudioGroups} from '../../lib/player/menuOrder';
afterEach(cleanup);
const choice=(id,height,languages,extra={})=>({id,label:id,quality:`${height}p`,height,source:{id,provider:id,masterUrl:`https://fixture/${id}.m3u8`,quality:`${height}p`,languages,selectableAudio:true,...extra}});

describe('Telugu-first modals',()=>{
 it('keeps Telugu visible before truncation, without promoting catalogue-only availability',()=>{
  const s=choice('NetMirror',1080,['English','Hindi','Kannada','Malayalam','Tamil','Telugu']).source;
  expect(menuLanguages([s]).slice(0,3)).toEqual(['Telugu','English','Hindi']);expect(s.languages[0]).toBe('English');
  expect(menuLanguages([{languages:['Hindi'],catalogLanguages:['Telugu']}])).toEqual(['Hindi']);
 });
 it('sorts Telugu by quality before format and keeps unsupported last without mutating input',()=>{
  const rows=[choice('hi',2160,['Hindi']),choice('te480',480,['te']),choice('te1080',1080,['Telugu']),choice('te4k',2160,['Telugu'],{progressive:true}),{...choice('bad',4320,['Telugu']),unsupported:true}];
  const ids=rows.map(r=>r.id);expect(orderMenuChoices(rows).map(r=>r.id)).toEqual(['te4k','te1080','te480','hi','bad']);expect(rows.map(r=>r.id)).toEqual(ids);
 });
 it('orders providers by Telugu quality and keeps source identity on click',()=>{
  const choices=[choice('HindiServer',2160,['Hindi']),choice('NetMirror',720,['English','Hindi','Kannada','Telugu']),choice('MultiMovies',2160,['Telugu'])];
  const pick=vi.fn();const r=render(<VideoMenu choices={choices} currentId="HindiServer" open onToggle={()=>{}} onPick={pick}/>);
  const rows=r.getAllByRole('menuitemradio');expect(rows.map(e=>e.textContent.match(/HindiServer|NetMirror|MultiMovies/)[0])).toEqual(['MultiMovies','NetMirror','HindiServer']);expect(rows[1].textContent).toContain('Telugu, Hindi, English');expect(rows[1].textContent).not.toMatch(/\+1/);
  // Every panel opens on its active (checked) row; Telugu still sorts first.
  expect(document.activeElement).toBe(rows[2]);
  fireEvent.click(rows[0]);fireEvent.click(r.getAllByRole('menuitemradio')[0]);expect(pick.mock.calls[0][0]).toBe(choices[2]);
 });
 it('sorts one provider Telugu-first and preserves the selected tick',()=>{
  const choices=[choice('hi',2160,['Hindi']),choice('low',480,['Telugu']),choice('high',1080,['Telugu'])].map(c=>({...c,source:{...c.source,providerGroup:'Provider'}}));
  const r=render(<VideoMenu choices={choices} currentId="hi" open provider="Provider" onProvider={()=>{}} onToggle={()=>{}}/>);
  const rows=r.getAllByRole('menuitemradio');expect(rows.map(e=>e.textContent.match(/\d+p/)[0])).toEqual(['1080p','480p','2160p']);expect(rows[2].getAttribute('aria-checked')).toBe('true');
 });
 it('moves the Telugu section first but keeps truthful headers and the actual picked id',()=>{
  const tracks=[{id:'hi',name:'Hindi',kind:'in-file'},{id:'ta',name:'Tamil',kind:'pairable'},{id:'te',name:'Telugu',kind:'pairable'}];
  expect(orderAudioGroups(tracks,'hi').map(t=>t.id)).toEqual(['te','ta','hi']);const pick=vi.fn();
  const r=render(<AudioMenu audioTracks={tracks} currentAudio="hi" open onToggle={()=>{}} onPickAudio={pick}/>);
  expect(r.getAllByRole('menuitemradio').map(e=>e.textContent)).toEqual(['Telugu','Tamil','Hindi']);fireEvent.click(r.getAllByRole('menuitemradio')[0]);expect(pick).toHaveBeenCalledWith('te');expect(r.getByText('Other servers')).toBeTruthy();
 });
 it('provider summaries exclude unsupported Telugu while disabled stream details retain it',()=>{
  const hi=choice('hi',1080,['Hindi']);const te={...choice('te',2160,['Telugu']),unsupported:true};
  const choices=[hi,te].map(c=>({...c,source:{...c.source,providerGroup:'Provider'}}));
  const r=render(<VideoMenu choices={choices} currentId="hi" open onToggle={()=>{}}/>);
  const provider=r.getAllByRole('menuitemradio')[0];expect(provider.textContent).toContain('Hindi');expect(provider.textContent).not.toContain('Telugu');
  fireEvent.click(provider);expect(r.getAllByRole('menuitemradio')[1].textContent).toContain('Telugu');
 });

 it('prioritizes annotated Telugu track labels without rewriting displayed labels',()=>{
  const tracks=[{id:'hi',name:'Hindi',kind:'in-file'},{id:'te',name:'Telugu 5.1',kind:'in-file'}];
  expect(orderAudioGroups(tracks,'hi').map(t=>t.id)).toEqual(['te','hi']);expect(tracks[1].name).toBe('Telugu 5.1');
 });

});
