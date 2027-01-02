// Saves a full copy of the 888 Laundry Mart database to this Google account's Drive every evening.
// Run setup() once. It shows a secret: put it in the app's settings as BACKUP_TOKEN and restart the app.
// The script can only see files it made itself. If a copy fails, Google emails the script's owner.
const SOURCE = 'https://888laundrymart.co.ke/api/backup';
const FOLDER = '888 Laundry daily copies';
const KEEP = 60;

function setup() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('TOKEN')) {
    props.setProperty('TOKEN', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  }
  if (!props.getProperty('FOLDER_ID')) {
    const folder = Drive.Files.create({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' });
    props.setProperty('FOLDER_ID', folder.id);
  }
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('dailyCopy').timeBased().everyDays(1).atHour(21).inTimezone('Africa/Nairobi').create();
  console.log('BACKUP_TOKEN: ' + props.getProperty('TOKEN'));
}

function dailyCopy() {
  const props = PropertiesService.getScriptProperties();
  const res = UrlFetchApp.fetch(SOURCE, { headers: { 'X-Backup-Token': props.getProperty('TOKEN') }, followRedirects: false, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('The app refused the copy (' + res.getResponseCode() + '). Check BACKUP_TOKEN and that the site is up.');
  const bytes = res.getContent();
  const start = bytes.slice(0, 15).map((b) => String.fromCharCode(b)).join('');
  if (start !== 'SQLite format 3') throw new Error('What came back is not a database copy.');

  const folder = props.getProperty('FOLDER_ID');
  const day = Utilities.formatDate(new Date(), 'Africa/Nairobi', 'yyyy-MM-dd');
  const name = 'laundry-' + day + '.db';
  const saved = Drive.Files.create({ name: name, parents: [folder] }, Utilities.newBlob(bytes, 'application/octet-stream', name), { fields: 'id,size' });
  if (Number(saved.size) !== bytes.length) throw new Error('The copy in Drive is incomplete.');

  // Only after a good copy: move the oldest ones to the bin.
  const files = Drive.Files.list({ q: "'" + folder + "' in parents and trashed = false", orderBy: 'createdTime desc', pageSize: 200, fields: 'files(id)' }).files;
  files.slice(KEEP).forEach((f) => Drive.Files.update({ trashed: true }, f.id));
  console.log('Saved ' + name + ', ' + bytes.length + ' bytes.');
}
