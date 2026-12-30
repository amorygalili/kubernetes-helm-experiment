import { createTheme } from '@mui/material/styles';
import { createSvgIcon } from '@mui/material/utils';

export const theme = createTheme({
  cssVariables: true,
  colorSchemes: {
    light: { palette: { primary: { main: '#1f6f5c' }, background: { default: '#f5f7f6' } } },
    dark: { palette: { primary: { main: '#62bfa5' } } },
  },
  shape: { borderRadius: 8 },
  typography: {
    // System fonts, so the app works offline.
    fontFamily: 'system-ui, "Segoe UI", Roboto, sans-serif',
    h1: { fontSize: '1.6rem', fontWeight: 650 },
    h2: { fontSize: '1.15rem', fontWeight: 650 },
    button: { textTransform: 'none' },
  },
  components: {
    MuiTextField: { defaultProps: { size: 'small', fullWidth: true } },
    MuiButton: { defaultProps: { disableElevation: true } },
    MuiPaper: { defaultProps: { variant: 'outlined' } },
    MuiAccordion: { defaultProps: { disableGutters: true, variant: 'outlined' } },
  },
});

export const mono = 'ui-monospace, Consolas, monospace';

// The few icons in use, instead of the very large @mui/icons-material package.
export const AddIcon = createSvgIcon(<path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6z" />, 'Add');
export const CloseIcon = createSvgIcon(<path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4l5.6 5.6L5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z" />, 'Close');
export const ExpandIcon = createSvgIcon(<path d="M16.6 8.6 12 13.2 7.4 8.6 6 10l6 6 6-6z" />, 'Expand');
export const MenuIcon = createSvgIcon(<path d="M3 18h18v-2H3zm0-5h18v-2H3zm0-7v2h18V6z" />, 'Menu');
export const SearchIcon = createSvgIcon(<path d="M15.5 14h-.8l-.3-.3A6.5 6.5 0 1 0 13.7 14.4l.3.3v.8l5 5 1.5-1.5zm-6 0a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9" />, 'Search');
export const FileIcon = createSvgIcon(<path d="M6 2a2 2 0 0 0-2 2v16c0 1.1.9 2 2 2h12a2 2 0 0 0 2-2V8l-6-6zm7 7V3.5L18.5 9z" />, 'File');
export const FolderIcon = createSvgIcon(<path d="M10 4H4a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8z" />, 'Folder');
export const DeleteIcon = createSvgIcon(<path d="M6 19c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V7H6zM8 9h8v10H8zm7.5-5-1-1h-5l-1 1H5v2h14V4z" />, 'Delete');
