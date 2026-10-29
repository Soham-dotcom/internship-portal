/** Saves a downloaded file (an axios response with responseType "blob"). */
export const saveBlob = (data, fileName) => {
  const url = window.URL.createObjectURL(new Blob([data]));
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', fileName);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
};

/** Saves text (e.g. the one-time credentials CSV) as a file. */
export const saveText = (text, fileName, type = 'text/csv') => {
  saveBlob(new Blob([text], { type }), fileName);
};
